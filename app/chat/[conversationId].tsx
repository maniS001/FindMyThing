import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import {
    View, Text, TouchableOpacity, FlatList, Image, Modal, Linking, Animated, PanResponder,
    StyleSheet, Platform, ActivityIndicator, Keyboard, BackHandler, TextInput
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Notifications from 'expo-notifications';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
    Phone, Send, ArrowLeft, Check, CheckCheck, Clock,
    Plus, X, Camera, Image as ImageIcon, MapPin, ExternalLink,
    BellOff, MoreVertical, ShieldBan, CornerUpLeft, Copy, Trash2
} from 'lucide-react-native';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { API_URL } from '../../constants/api';
import chatService, { WSPayload } from '../../services/chatService';
import callNotificationBridge from '../../utils/callNotificationBridge';
import soundEffects from '../../utils/soundEffects';
import { pickImageFromGallery, takePhotoWithCamera } from '../../services/ImagePickerService';
import { convertImageToBase64 } from '../../utils/imageUtils';
import {
    ChatReplyReference,
    buildGoogleMapsUrl,
    encodeChatMessagePayload,
    formatChatMessagePreview,
    parseChatMessageContent,
} from '../../utils/chatMessagePayload';
import AppTextInput from '../../components/AppTextInput';
import ChatLocationModal from '../../components/ChatLocationModal';
import ConfirmModal from '../../components/ConfirmModal';
import UserProfileModal from '../../components/UserProfileModal';
import ZoomableImageModal from '../../components/ZoomableImageModal';
import activeChatTracker from '../../utils/activeChatTracker';
import { showAlert } from '../../utils/alert';

interface Message {
    id: string;
    content: string;
    senderId: string;
    senderName: string;
    createdAt: string;
    read: boolean;
    delivered?: boolean;
    pending?: boolean;
}

function formatMessageDate(dateStr: string): string {
    const d = new Date(dateStr);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const targetDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diffDays = Math.round((today.getTime() - targetDate.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatMessageTime(dateStr: string): string {
    const d = new Date(dateStr);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

interface SwipeReplyRowProps {
    onSwipeReply: () => void;
    accentColor: string;
    children: React.ReactNode;
}

function SwipeReplyRow({ onSwipeReply, accentColor, children }: SwipeReplyRowProps) {
    const translateX = useRef(new Animated.Value(0)).current;
    const triggeredRef = useRef(false);
    const onReplyRef = useRef(onSwipeReply);
    onReplyRef.current = onSwipeReply;

    const panResponder = useMemo(
        () =>
            PanResponder.create({
                onMoveShouldSetPanResponder: (_, gs) =>
                    gs.dx > 16 && Math.abs(gs.dx) > Math.abs(gs.dy) * 2.2,
                onPanResponderGrant: () => {
                    triggeredRef.current = false;
                },
                onPanResponderMove: (_, gs) => {
                    const offset = Math.max(0, Math.min(54, gs.dx * 0.65));
                    translateX.setValue(offset);
                    if (offset >= 42 && !triggeredRef.current) {
                        triggeredRef.current = true;
                    }
                },
                onPanResponderRelease: (_, gs) => {
                    if (triggeredRef.current || gs.dx >= 52) {
                        onReplyRef.current();
                    }
                    Animated.spring(translateX, {
                        toValue: 0,
                        useNativeDriver: true,
                        friction: 7,
                    }).start();
                },
                onPanResponderTerminate: () => {
                    Animated.spring(translateX, {
                        toValue: 0,
                        useNativeDriver: true,
                        friction: 7,
                    }).start();
                },
            }),
        [translateX]
    );

    const iconOpacity = translateX.interpolate({
        inputRange: [0, 18, 42],
        outputRange: [0, 0.5, 1],
        extrapolate: 'clamp',
    });

    return (
        <View style={{ position: 'relative' }} {...panResponder.panHandlers}>
            <Animated.View
                pointerEvents="none"
                style={{
                    position: 'absolute',
                    left: 6,
                    top: '50%',
                    marginTop: -12,
                    opacity: iconOpacity,
                }}
            >
                <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: accentColor + '22', alignItems: 'center', justifyContent: 'center' }}>
                    <CornerUpLeft size={14} color={accentColor} />
                </View>
            </Animated.View>
            <Animated.View style={{ transform: [{ translateX }] }}>
                {children}
            </Animated.View>
        </View>
    );
}

export default function ChatScreen() {
    const { conversationId, otherName } = useLocalSearchParams<{ conversationId: string; otherName: string }>();
    const { theme, colors } = useTheme();
    const { user, token } = useAuth();
    const router = useRouter();

    const [messages, setMessages] = useState<Message[]>([]);
    const [resolvedOtherName, setResolvedOtherName] = useState(otherName ? String(otherName) : '');
    const [otherUserId, setOtherUserId] = useState<string | null>(null);
    const [isBlockedByMe, setIsBlockedByMe] = useState(false);
    const [hasBlockedMe, setHasBlockedMe] = useState(false);
    const [muteChat, setMuteChat] = useState(false);
    const [muteCalls, setMuteCalls] = useState(false);
    const [profileModalVisible, setProfileModalVisible] = useState(false);
    const [text, setText] = useState('');
    const [loading, setLoading] = useState(true);
    const [keyboardHeight, setKeyboardHeight] = useState(0);
    const [showAttachMenu, setShowAttachMenu] = useState(false);
    const [pendingImageUri, setPendingImageUri] = useState<string | null>(null);
    const [sendingAttachment, setSendingAttachment] = useState(false);
    const [locationModalVisible, setLocationModalVisible] = useState(false);
    const [previewImageUri, setPreviewImageUri] = useState<string | null>(null);
    const [deleteMessageTarget, setDeleteMessageTarget] = useState<Message | null>(null);
    const [actionMessageTarget, setActionMessageTarget] = useState<Message | null>(null);
    const [replyingTo, setReplyingTo] = useState<ChatReplyReference | null>(null);
    const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
    const [deletingMessage, setDeletingMessage] = useState(false);
    const flatListRef = useRef<FlatList>(null);
    const inputRef = useRef<TextInput>(null);
    const callLockRef = useRef(false);
    const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const invertedMessages = useMemo(() => [...messages].reverse(), [messages]);

    const scrollToBottom = useCallback((animated = true) => {
        flatListRef.current?.scrollToOffset({ offset: 0, animated });
    }, []);

    const handleGoBack = useCallback(() => {
        if (router.canGoBack()) {
            router.back();
        } else {
            router.replace('/');
        }
    }, [router]);

    useEffect(() => {
        if (Platform.OS === 'web') return;
        const sub = BackHandler.addEventListener('hardwareBackPress', () => {
            if (!router.canGoBack()) {
                router.replace('/');
                return true;
            }
            return false;
        });
        return () => sub.remove();
    }, [router]);

    // Native keyboard listener (iOS & Android)
    useEffect(() => {
        const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
        const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

        const showSub = Keyboard.addListener(showEvent, (e) => {
            setKeyboardHeight(e.endCoordinates.height);
            requestAnimationFrame(() => scrollToBottom(false));
            setTimeout(() => scrollToBottom(true), 120);
        });
        const hideSub = Keyboard.addListener(hideEvent, () => {
            setKeyboardHeight(0);
        });

        return () => {
            showSub.remove();
            hideSub.remove();
        };
    }, []);

    // Mobile Web virtual keyboard listener (Chrome & Safari on Android/iOS)
    useEffect(() => {
        if (Platform.OS === 'web' && typeof window !== 'undefined' && window.visualViewport) {
            const handleViewportChange = () => {
                if (window.visualViewport) {
                    const diff = window.innerHeight - window.visualViewport.height;
                    // If height decreased by more than 80px, the soft keyboard is open
                    setKeyboardHeight(diff > 80 ? diff : 0);
                    setTimeout(() => scrollToBottom(true), 100);
                }
            };
            window.visualViewport.addEventListener('resize', handleViewportChange);
            window.visualViewport.addEventListener('scroll', handleViewportChange);
            return () => {
                window.visualViewport?.removeEventListener('resize', handleViewportChange);
                window.visualViewport?.removeEventListener('scroll', handleViewportChange);
            };
        }
    }, []);

    useEffect(() => {
        if (!token) {
            setLoading(false);
            router.replace({
                pathname: '/auth/login',
                params: { redirect: `/chat/${conversationId}` },
            } as never);
        }
    }, [token, conversationId, router]);

    useEffect(() => {
        if (otherName && String(otherName).trim()) {
            setResolvedOtherName(String(otherName));
        }
    }, [otherName]);

    const clearVisibleChatNotifications = useCallback(() => {
        if (!conversationId) return;
        const convIdStr = String(conversationId);
        callNotificationBridge.dismissChatNotifications(convIdStr);
        if (Platform.OS !== 'web') {
            Notifications.getPresentedNotificationsAsync()
                .then((list) => {
                    for (const notif of list || []) {
                        const data: any = notif?.request?.content?.data || {};
                        if (
                            data?.type === 'CHAT_MESSAGE' &&
                            (data?.conversationId === convIdStr || (otherUserId && data?.senderId === otherUserId))
                        ) {
                            Notifications.dismissNotificationAsync(notif.request.identifier).catch(() => {});
                        }
                    }
                })
                .catch(() => {});
        }
    }, [conversationId, otherUserId]);

    // Track active open chat so notifications are suppressed while viewing this exact chat (and resumed when leaving or backgrounded)
    useFocusEffect(
        useCallback(() => {
            if (!conversationId) return;
            activeChatTracker.setActiveChat(String(conversationId), otherUserId);
            chatService.setActiveChat(String(conversationId), otherUserId);
            clearVisibleChatNotifications();
            return () => {
                activeChatTracker.setActiveChat(null);
                chatService.setActiveChat(null);
            };
        }, [conversationId, otherUserId, clearVisibleChatNotifications])
    );

    // Load conversation metadata (for friend's name when opened from notification without params) & message history
    useEffect(() => {
        if (!token) return;
        fetch(`${API_URL}/conversations/${conversationId}`, {
            headers: { Authorization: `Bearer ${token}` }
        })
            .then(r => (r.ok ? r.json() : null))
            .then(meta => {
                if (meta?.otherName) {
                    setResolvedOtherName(meta.otherName);
                }
                if (meta?.otherUserId) {
                    setOtherUserId(meta.otherUserId);
                }
                if (typeof meta?.isBlockedByMe === 'boolean') setIsBlockedByMe(meta.isBlockedByMe);
                if (typeof meta?.hasBlockedMe === 'boolean') setHasBlockedMe(meta.hasBlockedMe);
                if (typeof meta?.muteChat === 'boolean') setMuteChat(meta.muteChat);
                if (typeof meta?.muteCalls === 'boolean') setMuteCalls(meta.muteCalls);
            })
            .catch(() => {});

        fetch(`${API_URL}/conversations/${conversationId}/messages`, {
            headers: { Authorization: `Bearer ${token}` }
        })
            .then(r => r.json())
            .then(data => {
                if (Array.isArray(data)) {
                    const mapped = data.map((m: any) => ({
                        id: m.id,
                        content: m.content,
                        senderId: m.senderId,
                        senderName: m.sender?.name || 'Unknown',
                        createdAt: m.createdAt,
                        read: Boolean(m.read),
                        delivered: Boolean(m.delivered || m.read),
                    }));
                    setMessages(mapped);
                    const peerMsg = mapped.find((m) => m.senderId !== user?.id && m.senderName && m.senderName !== 'Unknown');
                    if (peerMsg) {
                        setResolvedOtherName((curr) => curr || peerMsg.senderName);
                        setOtherUserId((curr) => curr || peerMsg.senderId);
                    }
                    chatService.sendReadReceipt(conversationId);
                    clearVisibleChatNotifications();
                    setTimeout(() => {
                        scrollToBottom(false);
                    }, 50);
                }
            })
            .finally(() => setLoading(false));
    }, [conversationId, token, scrollToBottom, user?.id]);

    // Handle real-time incoming messages & status updates
    const handleIncoming = useCallback((payload: WSPayload) => {
        if (payload.conversationId !== conversationId) return;

        setMessages(prev => {
            const isMine = payload.senderId === user?.id;
            if (payload.messageId && prev.some(m => m.id === payload.messageId)) {
                return prev;
            }
            let replaced = false;
            const next = prev.filter(m => {
                if (!m.pending || replaced) return true;
                if (payload.clientTempId && m.id === payload.clientTempId) {
                    replaced = true;
                    return false;
                }
                if (!payload.clientTempId && m.content === payload.content) {
                    replaced = true;
                    return false;
                }
                return true;
            });
            return [...next, {
                id: payload.messageId || Date.now().toString(),
                content: payload.content || '',
                senderId: payload.senderId || '',
                senderName: payload.senderName || 'Unknown',
                createdAt: payload.createdAt || new Date().toISOString(),
                read: !!payload.read,
                delivered: !!payload.delivered || !isMine
            }];
        });

        if (payload.senderId !== user?.id) {
            if (payload.messageId) {
                chatService.sendDeliveryReceipt(conversationId, payload.messageId);
            }
            chatService.sendReadReceipt(conversationId);
            clearVisibleChatNotifications();
        }

        setTimeout(() => scrollToBottom(true), 100);
    }, [conversationId, scrollToBottom, user?.id]);

    const handleDelivered = useCallback((payload: WSPayload) => {
        if (payload.conversationId !== conversationId) return;
        setMessages(prev => prev.map(m =>
            m.id === payload.messageId ? { ...m, delivered: true } : m
        ));
    }, [conversationId]);

    const handleRead = useCallback((payload: WSPayload) => {
        if (payload.conversationId !== conversationId) return;
        setMessages(prev => prev.map(m =>
            m.senderId === user?.id ? { ...m, read: true, delivered: true } : m
        ));
    }, [conversationId, user?.id]);

    const handleMessageDeleted = useCallback((payload: WSPayload) => {
        if (payload.conversationId !== conversationId || !payload.messageId) return;
        setMessages(prev => prev.filter(m => m.id !== payload.messageId));
    }, [conversationId]);

    useEffect(() => {
        const handleBlockUpdated = (payload: WSPayload) => {
            if (payload.byUserId && payload.byUserId === otherUserId && payload.targetUserId === user?.id) {
                setHasBlockedMe(Boolean(payload.blocked));
            }
        };
        chatService.on('CHAT_MESSAGE', handleIncoming);
        chatService.on('MESSAGE_DELIVERED', handleDelivered);
        chatService.on('MESSAGES_READ', handleRead);
        chatService.on('MESSAGE_DELETED', handleMessageDeleted);
        chatService.on('USER_BLOCK_UPDATED', handleBlockUpdated);

        return () => {
            chatService.off('CHAT_MESSAGE', handleIncoming);
            chatService.off('MESSAGE_DELIVERED', handleDelivered);
            chatService.off('MESSAGES_READ', handleRead);
            chatService.off('MESSAGE_DELETED', handleMessageDeleted);
            chatService.off('USER_BLOCK_UPDATED', handleBlockUpdated);
        };
    }, [handleIncoming, handleDelivered, handleRead, handleMessageDeleted, otherUserId, user?.id]);

    const sendViaRest = useCallback(async (content: string, tempId: string) => {
        if (!token) {
            setMessages(prev => prev.filter(m => m.id !== tempId));
            showAlert('Not signed in', 'Please log in again to send attachments.');
            return;
        }
        try {
            const res = await fetch(`${API_URL}/conversations/${conversationId}/messages`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ content }),
            });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data?.error || 'Failed to send message');
            }
            setMessages(prev => prev.map(m =>
                m.id === tempId
                    ? {
                        id: data.id,
                        content: data.content,
                        senderId: data.senderId,
                        senderName: data.sender?.name || user?.name || 'You',
                        createdAt: data.createdAt,
                        read: !!data.read,
                        delivered: true,
                    }
                    : m
            ));
        } catch (err: any) {
            setMessages(prev => prev.filter(m => m.id !== tempId));
            showAlert('Send failed', err?.message || 'Could not send attachment. Please try again.');
        }
    }, [conversationId, token, user?.name]);

    const appendOptimisticMessage = useCallback((content: string): string => {
        const tempId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const optimistic: Message = {
            id: tempId,
            content,
            senderId: user?.id || '',
            senderName: user?.name || 'You',
            createdAt: new Date().toISOString(),
            read: false,
            delivered: false,
            pending: true,
        };
        setMessages(prev => [...prev, optimistic]);
        setTimeout(() => scrollToBottom(true), 100);
        return tempId;
    }, [scrollToBottom, user?.id, user?.name]);

    const sendMessage = async () => {
        if (sendingAttachment) return;
        const captionOrText = text.trim();
        const activeReply = replyingTo;

        if (pendingImageUri) {
            const localUri = pendingImageUri;
            setPendingImageUri(null);
            setReplyingTo(null);
            setText('');
            setShowAttachMenu(false);
            setSendingAttachment(true);
            let tempId = '';
            try {
                const compressedUri = await convertImageToBase64(localUri, { maxWidth: 800, compress: 0.45 });
                const encoded = encodeChatMessagePayload({
                    kind: 'image',
                    uri: compressedUri,
                    caption: captionOrText || undefined,
                    ...(activeReply ? { replyTo: activeReply } : {}),
                });
                tempId = appendOptimisticMessage(encoded);
                await sendViaRest(encoded, tempId);
            } catch (err: any) {
                if (tempId) {
                    setMessages(prev => prev.filter(m => m.id !== tempId));
                }
                showAlert('Media error', err?.message || 'Could not process image.');
            } finally {
                setSendingAttachment(false);
            }
            return;
        }

        if (!captionOrText) return;
        const outgoingContent = activeReply
            ? encodeChatMessagePayload({ kind: 'text', text: captionOrText, replyTo: activeReply })
            : captionOrText;

        setText('');
        setReplyingTo(null);
        setShowAttachMenu(false);
        const tempId = appendOptimisticMessage(outgoingContent);
        chatService.sendMessage(conversationId, outgoingContent, tempId);

        // Keep keypad open without close-reopen flicker
        if (Platform.OS === 'web') {
            const el = inputRef.current as any;
            if (el && typeof document !== 'undefined' && document.activeElement !== el) {
                el.focus?.({ preventScroll: true });
            }
        } else {
            requestAnimationFrame(() => {
                inputRef.current?.focus();
            });
        }
    };

    const handlePickCamera = async () => {
        setShowAttachMenu(false);
        const uri = await takePhotoWithCamera();
        if (uri) {
            setPendingImageUri(uri);
        }
    };

    const handlePickGallery = async () => {
        setShowAttachMenu(false);
        const uris = await pickImageFromGallery(false);
        if (uris.length > 0) {
            setPendingImageUri(uris[0]);
        }
    };

    const handleSendLocation = (loc: { latitude: number; longitude: number; label: string }) => {
        setShowAttachMenu(false);
        const activeReply = replyingTo;
        setReplyingTo(null);
        const encoded = encodeChatMessagePayload({
            kind: 'location',
            latitude: loc.latitude,
            longitude: loc.longitude,
            label: loc.label,
            ...(activeReply ? { replyTo: activeReply } : {}),
        });
        const tempId = appendOptimisticMessage(encoded);
        chatService.sendMessage(conversationId, encoded, tempId);
    };

    const handleOpenLocation = async (latitude: number, longitude: number) => {
        const url = buildGoogleMapsUrl(latitude, longitude);
        try {
            await Linking.openURL(url);
        } catch {
            showAlert('Maps unavailable', 'Could not open map application for this location.');
        }
    };

    const startCall = () => {
        if (isBlockedByMe || hasBlockedMe) {
            showAlert(
                'Call Unavailable',
                isBlockedByMe
                    ? 'You blocked this user. Unblock them from their profile to call.'
                    : 'You cannot call this user right now.'
            );
            return;
        }
        if (callLockRef.current) return;
        callLockRef.current = true;
        soundEffects.startRingback();
        (router as any).push({
            pathname: '/call/[conversationId]',
            params: { conversationId, otherName: resolvedOtherName || otherName || 'User', isInitiator: 'true' }
        });
        setTimeout(() => { callLockRef.current = false; }, 1000);
    };

    const deleteMessage = async (msgId: string) => {
        if (msgId.startsWith('pending-')) {
            setMessages(prev => prev.filter(m => m.id !== msgId));
            setDeleteMessageTarget(null);
            return;
        }
        if (!token) return;
        setDeletingMessage(true);
        try {
            const res = await fetch(`${API_URL}/messages/${msgId}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!res.ok) throw new Error('Failed to delete message');
            setMessages(prev => prev.filter(m => m.id !== msgId));
            setDeleteMessageTarget(null);
        } catch (err: any) {
            showAlert('Error', err?.message || 'Could not delete message.');
        } finally {
            setDeletingMessage(false);
        }
    };

    const confirmDeleteMessage = (item: Message) => {
        setDeleteMessageTarget(item);
    };

    const startReplyToMessage = useCallback((item: Message) => {
        const preview = formatChatMessagePreview(item.content, 110);
        const senderLabel = item.senderId === user?.id ? 'You' : (resolvedOtherName || item.senderName || 'User');
        setReplyingTo({
            messageId: item.id,
            senderId: item.senderId,
            senderName: senderLabel,
            preview: preview || 'Message',
        });
        setActionMessageTarget(null);
        requestAnimationFrame(() => inputRef.current?.focus());
    }, [resolvedOtherName, user?.id]);

    const openMessageActions = (item: Message) => {
        setActionMessageTarget(item);
    };

    const jumpToMessage = useCallback((targetMsgId: string) => {
        const idx = invertedMessages.findIndex((m) => m.id === targetMsgId);
        if (idx === -1) return;
        try {
            flatListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.5 });
        } catch {}
        setHighlightedMessageId(targetMsgId);
        if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = setTimeout(() => {
            setHighlightedMessageId(null);
        }, 1400);
    }, [invertedMessages]);

    const handleCopyActionMessage = async () => {
        if (!actionMessageTarget) return;
        const parsed = parseChatMessageContent(actionMessageTarget.content);
        const copyable =
            parsed.kind === 'text'
                ? parsed.text
                : parsed.kind === 'image'
                    ? parsed.caption || ''
                    : parsed.label;
        if (copyable) {
            await Clipboard.setStringAsync(copyable).catch(() => {});
        }
        setActionMessageTarget(null);
    };

    const renderMessage = ({ item, index }: { item: Message; index: number }) => {
        const isMine = item.senderId === user?.id;
        // Data is inverted (newest first), so chronologically previous message is at index + 1
        const prevItem = index < invertedMessages.length - 1 ? invertedMessages[index + 1] : null;
        const isNewDate = !prevItem ||
            new Date(item.createdAt).toDateString() !== new Date(prevItem.createdAt).toDateString();
        const parsed = parseChatMessageContent(item.content);
        const isHighlighted = highlightedMessageId === item.id;

        return (
            <View>
                {/* Date Header for first message of each day */}
                {isNewDate && (
                    <View style={styles.dateDivider}>
                        <View style={[styles.datePill, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            <Text style={[styles.dateText, { color: colors.textSecondary }]}>
                                {formatMessageDate(item.createdAt)}
                            </Text>
                        </View>
                    </View>
                )}

                {/* Message Bubble (Swipe right or long-press to reply) */}
                <SwipeReplyRow onSwipeReply={() => startReplyToMessage(item)} accentColor={colors.primary}>
                    <View style={[styles.msgRow, isMine ? styles.msgRowRight : styles.msgRowLeft]}>
                        <TouchableOpacity
                            activeOpacity={0.9}
                            onLongPress={() => openMessageActions(item)}
                            delayLongPress={320}
                            style={[
                                styles.bubble,
                                isMine
                                    ? { backgroundColor: theme === 'dark' ? '#2563EB' : colors.primary }
                                    : { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1 },
                                isHighlighted && { borderColor: '#F59E0B', borderWidth: 2 },
                            ]}
                        >
                            {parsed.replyTo && (
                                <TouchableOpacity
                                    activeOpacity={0.8}
                                    onPress={() => jumpToMessage(parsed.replyTo!.messageId)}
                                    style={[
                                        styles.replyQuoteBox,
                                        {
                                            backgroundColor: isMine ? 'rgba(255,255,255,0.16)' : colors.background,
                                            borderLeftColor: isMine ? '#93C5FD' : colors.primary,
                                        },
                                    ]}
                                >
                                    <Text
                                        style={[styles.replyQuoteSender, { color: isMine ? '#E0F2FE' : colors.primary }]}
                                        numberOfLines={1}
                                    >
                                        {parsed.replyTo.senderName || 'Message'}
                                    </Text>
                                    <Text
                                        style={[styles.replyQuoteText, { color: isMine ? 'rgba(255,255,255,0.88)' : colors.textSecondary }]}
                                        numberOfLines={2}
                                    >
                                        {parsed.replyTo.preview}
                                    </Text>
                                </TouchableOpacity>
                            )}
                            {parsed.kind === 'image' ? (
                                <View style={styles.attachmentContent}>
                                    <TouchableOpacity
                                        activeOpacity={0.85}
                                        onPress={() => setPreviewImageUri(parsed.uri)}
                                        onLongPress={() => openMessageActions(item)}
                                        delayLongPress={320}
                                    >
                                        <Image source={{ uri: parsed.uri }} style={styles.msgImage} resizeMode="contain" />
                                    </TouchableOpacity>
                                    {!!parsed.caption && (
                                        <Text style={[styles.msgText, { color: isMine ? '#FFF' : colors.text, marginTop: 6 }]}>
                                            {parsed.caption}
                                        </Text>
                                    )}
                                </View>
                            ) : parsed.kind === 'location' ? (
                                <TouchableOpacity
                                    activeOpacity={0.85}
                                    style={[
                                        styles.locationCard,
                                        {
                                            backgroundColor: isMine ? 'rgba(255,255,255,0.16)' : colors.background,
                                            borderColor: isMine ? 'rgba(255,255,255,0.28)' : colors.border,
                                        }
                                    ]}
                                    onPress={() => handleOpenLocation(parsed.latitude, parsed.longitude)}
                                    onLongPress={() => openMessageActions(item)}
                                    delayLongPress={320}
                                >
                                    <View style={styles.locationHeader}>
                                        <View style={[styles.locationPinBadge, { backgroundColor: isMine ? 'rgba(255,255,255,0.25)' : colors.primary + '20' }]}>
                                            <MapPin size={18} color={isMine ? '#FFF' : colors.primary} />
                                        </View>
                                        <View style={{ flex: 1 }}>
                                            <Text style={[styles.locationTitle, { color: isMine ? '#FFF' : colors.text }]} numberOfLines={2}>
                                                {parsed.label}
                                            </Text>
                                            <Text style={[styles.locationCoords, { color: isMine ? 'rgba(255,255,255,0.78)' : colors.textSecondary }]}>
                                                {parsed.latitude.toFixed(4)}, {parsed.longitude.toFixed(4)}
                                            </Text>
                                        </View>
                                    </View>
                                    <View style={styles.locationFooter}>
                                        <ExternalLink size={13} color={isMine ? '#FFF' : colors.primary} />
                                        <Text style={[styles.locationAction, { color: isMine ? '#FFF' : colors.primary }]}>
                                            Open in Maps
                                        </Text>
                                    </View>
                                </TouchableOpacity>
                            ) : (
                                <Text style={[styles.msgText, { color: isMine ? '#FFF' : colors.text }]}>{parsed.text}</Text>
                            )}
                            <View style={styles.metaRow}>
                                <Text style={[styles.msgTime, { color: isMine ? 'rgba(255,255,255,0.7)' : colors.textSecondary }]}>
                                    {formatMessageTime(item.createdAt)}
                                </Text>

                                {/* Status ticks for sender */}
                                {isMine && (
                                    <View style={[styles.tickContainer, item.read && styles.readTickPill]}>
                                        {item.pending ? (
                                            <Clock size={11} color="rgba(255,255,255,0.8)" />
                                        ) : item.read ? (
                                            <CheckCheck size={14} color="#4ADE80" strokeWidth={2.5} />
                                        ) : item.delivered ? (
                                            <CheckCheck size={14} color="rgba(255,255,255,0.85)" />
                                        ) : (
                                            <Check size={13} color="rgba(255,255,255,0.85)" />
                                        )}
                                    </View>
                                )}
                            </View>
                        </TouchableOpacity>
                    </View>
                </SwipeReplyRow>
            </View>
        );
    };

    return (
        <SafeAreaView
            style={[styles.container, { backgroundColor: colors.background }]}
            edges={keyboardHeight > 0 ? ['top'] : ['top', 'bottom']}
        >
            {/* Header */}
            <View style={[styles.header, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
                <TouchableOpacity onPress={handleGoBack} style={styles.headerBtn}>
                    <ArrowLeft size={22} color={colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                    style={styles.headerProfileTrigger}
                    activeOpacity={0.75}
                    onPress={() => { if (otherUserId) setProfileModalVisible(true); }}
                >
                    <View style={[styles.headerAvatar, isBlockedByMe && { backgroundColor: '#64748B' }]}>
                        <Text style={styles.headerAvatarText}>{(resolvedOtherName || '?')[0].toUpperCase()}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={[styles.headerName, { color: colors.text }]} numberOfLines={1}>
                                {resolvedOtherName || 'Chat'}
                            </Text>
                            {(muteChat || muteCalls) && (
                                <BellOff size={14} color="#F59E0B" />
                            )}
                        </View>
                        {otherUserId ? (
                            <Text style={{ fontSize: 11, color: colors.textSecondary }}>
                                {isBlockedByMe ? 'Blocked • Tap to manage' : 'Tap for profile, mute, report'}
                            </Text>
                        ) : null}
                    </View>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.callBtn, { backgroundColor: colors.primary + '20' }]} onPress={startCall}>
                    <Phone size={20} color={colors.primary} />
                </TouchableOpacity>
                {otherUserId ? (
                    <TouchableOpacity
                        style={[styles.headerBtn, { padding: 6 }]}
                        onPress={() => setProfileModalVisible(true)}
                    >
                        <MoreVertical size={20} color={colors.text} />
                    </TouchableOpacity>
                ) : null}
            </View>

            {/* Messages List */}
            {loading ? (
                <View style={styles.center}><ActivityIndicator color={colors.primary} /></View>
            ) : messages.length === 0 ? (
                <View style={styles.emptyContainer}>
                    <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                        No messages yet. Say hi! 👋
                    </Text>
                </View>
            ) : (
                <FlatList
                    ref={flatListRef}
                    data={invertedMessages}
                    inverted
                    keyExtractor={m => m.id}
                    renderItem={renderMessage}
                    contentContainerStyle={styles.list}
                    keyboardShouldPersistTaps="always"
                    initialNumToRender={20}
                    maxToRenderPerBatch={20}
                    onScrollToIndexFailed={(info) => {
                        setTimeout(() => {
                            flatListRef.current?.scrollToOffset({
                                offset: Math.max(0, info.averageItemLength * info.index),
                                animated: true,
                            });
                        }, 80);
                    }}
                />
            )}

            {/* Pending Photo Preview */}
            {pendingImageUri && (
                <View style={[styles.pendingBar, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
                    <TouchableOpacity activeOpacity={0.85} onPress={() => setPreviewImageUri(pendingImageUri)}>
                        <Image source={{ uri: pendingImageUri }} style={styles.pendingThumb} />
                    </TouchableOpacity>
                    <View style={{ flex: 1 }}>
                        <Text style={[styles.pendingTitle, { color: colors.text }]}>Photo ready to send</Text>
                        <Text style={[styles.pendingSub, { color: colors.textSecondary }]}>Tap photo to zoom or add a caption</Text>
                    </View>
                    <TouchableOpacity onPress={() => setPendingImageUri(null)} style={styles.pendingClose}>
                        <X size={18} color={colors.textSecondary} />
                    </TouchableOpacity>
                </View>
            )}

            {/* Quoted Reply Preview Bar */}
            {replyingTo && (
                <View style={[styles.replyBar, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
                    <View style={[styles.replyBarAccent, { backgroundColor: colors.primary }]} />
                    <View style={{ flex: 1 }}>
                        <Text style={[styles.replyBarSender, { color: colors.primary }]} numberOfLines={1}>
                            Replying to {replyingTo.senderName || 'Message'}
                        </Text>
                        <Text style={[styles.replyBarPreview, { color: colors.textSecondary }]} numberOfLines={1}>
                            {replyingTo.preview}
                        </Text>
                    </View>
                    <TouchableOpacity onPress={() => setReplyingTo(null)} style={styles.pendingClose}>
                        <X size={18} color={colors.textSecondary} />
                    </TouchableOpacity>
                </View>
            )}

            {/* Attachment Tray (Camera / Gallery / Location) */}
            {showAttachMenu && (
                <View style={[styles.attachTray, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
                    {Platform.OS !== 'web' && (
                        <TouchableOpacity style={styles.attachOption} onPress={handlePickCamera}>
                            <View style={[styles.attachIconCircle, { backgroundColor: '#10B98120' }]}>
                                <Camera size={20} color="#10B981" />
                            </View>
                            <Text style={[styles.attachLabel, { color: colors.text }]}>Camera</Text>
                        </TouchableOpacity>
                    )}
                    <TouchableOpacity style={styles.attachOption} onPress={handlePickGallery}>
                        <View style={[styles.attachIconCircle, { backgroundColor: '#6366F120' }]}>
                            <ImageIcon size={20} color="#6366F1" />
                        </View>
                        <Text style={[styles.attachLabel, { color: colors.text }]}>Photo</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                        style={styles.attachOption}
                        onPress={() => {
                            setShowAttachMenu(false);
                            setLocationModalVisible(true);
                        }}
                    >
                        <View style={[styles.attachIconCircle, { backgroundColor: '#F59E0B20' }]}>
                            <MapPin size={20} color="#F59E0B" />
                        </View>
                        <Text style={[styles.attachLabel, { color: colors.text }]}>Location</Text>
                    </TouchableOpacity>
                </View>
            )}

            {/* Input Bar or Blocked Notice */}
            {(isBlockedByMe || hasBlockedMe) ? (
                <View style={[styles.blockedBar, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
                    <ShieldBan size={18} color="#EF4444" />
                    <Text style={[styles.blockedBarText, { color: colors.textSecondary }]}>
                        {isBlockedByMe
                            ? 'You blocked this user. Unblock from their profile to message or call.'
                            : 'You cannot send messages in this conversation.'}
                    </Text>
                    {isBlockedByMe && otherUserId && (
                        <TouchableOpacity
                            style={[styles.unblockChip, { backgroundColor: colors.primary }]}
                            onPress={() => setProfileModalVisible(true)}
                        >
                            <Text style={{ color: '#FFF', fontSize: 12, fontWeight: '700' }}>Manage</Text>
                        </TouchableOpacity>
                    )}
                </View>
            ) : (
            <View style={[
                styles.inputBar,
                { backgroundColor: colors.surface, borderTopColor: colors.border },
                keyboardHeight > 0 && { marginBottom: keyboardHeight }
            ]}>
                <TouchableOpacity
                    style={[styles.attachBtn, { backgroundColor: showAttachMenu ? colors.primary + '20' : colors.background, borderColor: colors.border }]}
                    onPress={() => setShowAttachMenu(prev => !prev)}
                >
                    {showAttachMenu ? <X size={20} color={colors.primary} /> : <Plus size={20} color={colors.primary} />}
                </TouchableOpacity>
                <AppTextInput
                    ref={inputRef}
                    bordered
                    style={[styles.input, { backgroundColor: colors.background, color: colors.text }]}
                    value={text}
                    onChangeText={setText}
                    placeholder={pendingImageUri ? 'Add a caption...' : 'Type a message...'}
                    multiline
                    blurOnSubmit={false}
                    submitBehavior="submit"
                    maxLength={1000}
                    returnKeyType="send"
                    onFocus={() => {
                        setShowAttachMenu(false);
                        requestAnimationFrame(() => scrollToBottom(false));
                        setTimeout(() => {
                            scrollToBottom(true);
                            if (Platform.OS === 'web' && inputRef.current) {
                                (inputRef.current as any)?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
                            }
                        }, 150);
                    }}
                    onSubmitEditing={sendMessage}
                />
                <TouchableOpacity
                    style={[styles.sendBtn, { backgroundColor: (text.trim() || pendingImageUri) && !sendingAttachment ? colors.primary : colors.border }]}
                    onPress={sendMessage}
                    disabled={Platform.OS !== 'web' ? ((!text.trim() && !pendingImageUri) || sendingAttachment) : false}
                    {...(Platform.OS === 'web'
                        ? {
                            onMouseDown: (e: any) => e?.preventDefault?.(),
                            onPointerDown: (e: any) => e?.preventDefault?.(),
                            tabIndex: -1,
                        } as any
                        : {})}
                >
                    {sendingAttachment ? (
                        <ActivityIndicator size="small" color="#FFF" />
                    ) : (
                        <Send size={20} color="#FFF" />
                    )}
                </TouchableOpacity>
            </View>
            )}

            <ChatLocationModal
                visible={locationModalVisible}
                onClose={() => setLocationModalVisible(false)}
                onSelectLocation={handleSendLocation}
            />

            <ZoomableImageModal
                visible={!!previewImageUri}
                uri={previewImageUri}
                onClose={() => setPreviewImageUri(null)}
            />

            <Modal
                visible={!!actionMessageTarget}
                transparent
                animationType="fade"
                onRequestClose={() => setActionMessageTarget(null)}
            >
                <TouchableOpacity
                    style={styles.actionSheetOverlay}
                    activeOpacity={1}
                    onPress={() => setActionMessageTarget(null)}
                >
                    <View style={[styles.actionSheetCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        {actionMessageTarget && (
                            <Text style={[styles.actionSheetPreview, { color: colors.textSecondary }]} numberOfLines={2}>
                                {formatChatMessagePreview(actionMessageTarget.content, 100)}
                            </Text>
                        )}
                        <TouchableOpacity
                            style={[styles.actionSheetRow, { borderBottomColor: colors.border }]}
                            onPress={() => { if (actionMessageTarget) startReplyToMessage(actionMessageTarget); }}
                        >
                            <CornerUpLeft size={18} color={colors.primary} />
                            <Text style={[styles.actionSheetLabel, { color: colors.text }]}>Reply to Message</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.actionSheetRow, { borderBottomColor: colors.border }]}
                            onPress={handleCopyActionMessage}
                        >
                            <Copy size={18} color={colors.text} />
                            <Text style={[styles.actionSheetLabel, { color: colors.text }]}>Copy Text</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={styles.actionSheetRow}
                            onPress={() => {
                                const target = actionMessageTarget;
                                setActionMessageTarget(null);
                                if (target) confirmDeleteMessage(target);
                            }}
                        >
                            <Trash2 size={18} color="#EF4444" />
                            <Text style={[styles.actionSheetLabel, { color: '#EF4444' }]}>Delete Message</Text>
                        </TouchableOpacity>
                    </View>
                </TouchableOpacity>
            </Modal>

            <ConfirmModal
                visible={!!deleteMessageTarget}
                title="Delete Message?"
                message="Do you want to delete this message?"
                confirmText="Delete"
                cancelText="Cancel"
                type="danger"
                loading={deletingMessage}
                onCancel={() => { if (!deletingMessage) setDeleteMessageTarget(null); }}
                onConfirm={() => { if (deleteMessageTarget) deleteMessage(deleteMessageTarget.id); }}
            />

            <UserProfileModal
                visible={profileModalVisible}
                userId={otherUserId}
                fallbackName={resolvedOtherName || 'User'}
                conversationId={conversationId}
                contextType="CHAT"
                onClose={() => setProfileModalVisible(false)}
                onStatusChange={(st) => {
                    setIsBlockedByMe(st.isBlockedByMe);
                    setHasBlockedMe(st.hasBlockedMe);
                    setMuteChat(st.muteChat);
                    setMuteCalls(st.muteCalls);
                }}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    header: {
        flexDirection: 'row', alignItems: 'center',
        paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, gap: 12
    },
    headerBtn: { padding: 4 },
    headerProfileTrigger: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    headerAvatar: {
        width: 38, height: 38, borderRadius: 19,
        backgroundColor: '#7C3AED', justifyContent: 'center', alignItems: 'center'
    },
    headerAvatarText: { color: '#FFF', fontWeight: 'bold', fontSize: 16 },
    headerName: { fontSize: 17, fontWeight: '600', flexShrink: 1 },
    callBtn: { padding: 10, borderRadius: 20 },
    blockedBar: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderTopWidth: 1,
        gap: 10,
    },
    blockedBarText: {
        flex: 1,
        fontSize: 13,
        lineHeight: 18,
    },
    unblockChip: {
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 10,
    },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    list: { padding: 16, gap: 8 },
    dateDivider: {
        alignItems: 'center',
        marginVertical: 12,
    },
    datePill: {
        paddingHorizontal: 12,
        paddingVertical: 4,
        borderRadius: 12,
        borderWidth: 1,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.05,
        shadowRadius: 2,
        elevation: 1,
    },
    dateText: {
        fontSize: 11,
        fontWeight: '600',
    },
    msgRow: { flexDirection: 'row', marginBottom: 4 },
    msgRowRight: { justifyContent: 'flex-end' },
    msgRowLeft: { justifyContent: 'flex-start' },
    bubble: { maxWidth: '78%', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8 },
    msgText: { fontSize: 13.5, lineHeight: 19 },
    metaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        marginTop: 3,
        gap: 4,
    },
    msgTime: { fontSize: 10 },
    tickContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        marginLeft: 2,
    },
    readTickPill: {
        backgroundColor: 'rgba(15, 23, 42, 0.32)',
        borderRadius: 8,
        paddingHorizontal: 4,
        paddingVertical: 1,
    },
    replyQuoteBox: {
        borderLeftWidth: 3,
        borderRadius: 8,
        paddingHorizontal: 9,
        paddingVertical: 6,
        marginBottom: 6,
    },
    replyQuoteSender: {
        fontSize: 11,
        fontWeight: '700',
        marginBottom: 1,
    },
    replyQuoteText: {
        fontSize: 12,
        lineHeight: 16,
    },
    replyBar: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderTopWidth: 1,
        gap: 10,
    },
    replyBarAccent: {
        width: 3,
        height: 32,
        borderRadius: 2,
    },
    replyBarSender: {
        fontSize: 12,
        fontWeight: '700',
    },
    replyBarPreview: {
        fontSize: 12,
    },
    actionSheetOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.55)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 24,
    },
    actionSheetCard: {
        width: '100%',
        maxWidth: 320,
        borderRadius: 18,
        borderWidth: 1,
        overflow: 'hidden',
    },
    actionSheetPreview: {
        fontSize: 12,
        paddingHorizontal: 16,
        paddingTop: 14,
        paddingBottom: 8,
    },
    actionSheetRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 14,
        borderBottomWidth: 1,
    },
    actionSheetLabel: {
        fontSize: 15,
        fontWeight: '600',
    },
    emptyContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingTop: 80 },
    emptyText: { fontSize: 15 },
    inputBar: {
        flexDirection: 'row', alignItems: 'flex-end',
        paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: 1, gap: 10
    },
    attachBtn: {
        width: 44, height: 44, borderRadius: 22, borderWidth: 1,
        justifyContent: 'center', alignItems: 'center'
    },
    attachTray: {
        flexDirection: 'row',
        justifyContent: 'space-around',
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderTopWidth: 1,
    },
    attachOption: { alignItems: 'center', gap: 6, minWidth: 72 },
    attachIconCircle: {
        width: 46, height: 46, borderRadius: 23,
        justifyContent: 'center', alignItems: 'center',
    },
    attachLabel: { fontSize: 12, fontWeight: '600' },
    pendingBar: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderTopWidth: 1,
        gap: 12,
    },
    pendingThumb: { width: 48, height: 48, borderRadius: 8 },
    pendingTitle: { fontSize: 13, fontWeight: '700' },
    pendingSub: { fontSize: 12 },
    pendingClose: { padding: 6 },
    attachmentContent: { maxWidth: 230 },
    msgImage: { width: 220, height: 170, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.08)' },
    locationCard: {
        borderRadius: 12,
        borderWidth: 1,
        padding: 10,
        minWidth: 200,
        gap: 8,
    },
    locationHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    locationPinBadge: {
        width: 34, height: 34, borderRadius: 17,
        justifyContent: 'center', alignItems: 'center',
    },
    locationTitle: { fontSize: 14, fontWeight: '700' },
    locationCoords: { fontSize: 11, marginTop: 2 },
    locationFooter: { flexDirection: 'row', alignItems: 'center', gap: 5, justifyContent: 'flex-end' },
    locationAction: { fontSize: 12, fontWeight: '700' },
    lightboxOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.92)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 16,
    },
    lightboxClose: {
        position: 'absolute',
        top: 48,
        right: 20,
        zIndex: 10,
        padding: 8,
        borderRadius: 20,
        backgroundColor: 'rgba(255,255,255,0.16)',
    },
    lightboxImage: { width: '100%', height: '80%' },
    input: {
        flex: 1, borderRadius: 20, borderWidth: 1,
        paddingHorizontal: 14, paddingVertical: 9, fontSize: 13.5,
        maxHeight: 116, minHeight: 42
    },
    sendBtn: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' }
});
