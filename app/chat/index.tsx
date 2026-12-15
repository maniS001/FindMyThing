import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, FlatList, StyleSheet, ActivityIndicator, Platform, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { BellOff, Handshake, Menu, MessageCircle, Search, ShieldAlert, ShieldCheck, Trash2, X } from 'lucide-react-native';
import AppMenuModal from '../../components/AppMenuModal';
import AppTextInput from '../../components/AppTextInput';
import ConfirmModal from '../../components/ConfirmModal';
import DesktopNavbar from '../../components/DesktopNavbar';
import FloatingDock from '../../components/FloatingDock';
import UserProfileModal from '../../components/UserProfileModal';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { API_URL } from '../../constants/api';
import chatService, { WSPayload } from '../../services/chatService';
import { formatChatMessagePreview } from '../../utils/chatMessagePayload';
import { showAlert } from '../../utils/alert';


interface Conversation {
    id: string;
    initiatorId: string;
    recipientId: string;
    otherUserId?: string;
    muteChat?: boolean;
    muteCalls?: boolean;
    isBlockedByMe?: boolean;
    hasBlockedMe?: boolean;
    unreadCount?: number;
    initiator: { id: string; name: string };
    recipient: { id: string; name: string };
    complaint?: { id: string; name: string } | null;
    messages: { id?: string; content: string; senderId?: string; read?: boolean; createdAt: string }[];
    updatedAt: string;
}

export default function ChatInbox() {
    const { colors } = useTheme();
    const { user, token } = useAuth();
    const router = useRouter();
    const { width } = useWindowDimensions();
    const isDesktopWeb = Platform.OS === 'web' && width >= 960;
    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [loading, setLoading] = useState(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [menuVisible, setMenuVisible] = useState(false);
    const [profileTarget, setProfileTarget] = useState<{ userId: string; name: string; conversationId: string } | null>(null);
    const navLockRef = useRef(false);
    const longPressGuardRef = useRef(false);

    const fetchConversations = useCallback((queryText = '') => {
        if (!token) return;
        const qParam = queryText.trim() ? `?q=${encodeURIComponent(queryText.trim())}` : '';
        fetch(`${API_URL}/conversations${qParam}`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => r.json())
            .then(data => { if (Array.isArray(data)) setConversations(data); })
            .finally(() => setLoading(false));
    }, [token]);

    useFocusEffect(
        useCallback(() => {
            navLockRef.current = false;
            fetchConversations(searchQuery);
        }, [fetchConversations, searchQuery])
    );

    useEffect(() => {
        if (!token) return;
        const t = setTimeout(() => {
            fetchConversations(searchQuery);
        }, 250);
        return () => clearTimeout(t);
    }, [searchQuery, fetchConversations, token]);

    // Real-time updates on the Messages page so incoming messages update last preview, order & unread badge immediately
    useEffect(() => {
        const handleIncoming = (payload: WSPayload) => {
            if (!payload?.conversationId) return;
            const createdAt = payload.createdAt || new Date().toISOString();
            const isFromOther = Boolean(payload.senderId && payload.senderId !== user?.id);

            let matchedExisting = false;
            setConversations(prev => {
                const idx = prev.findIndex(c => {
                    if (c.id === payload.conversationId) return true;
                    const other = c.initiatorId === user?.id ? c.recipient : c.initiator;
                    return Boolean(payload.senderId && payload.senderId !== user?.id && other?.id === payload.senderId);
                });
                if (idx === -1) return prev;
                matchedExisting = true;
                const target = prev[idx];
                const lastExisting = target.messages?.[0];
                if (payload.messageId && lastExisting?.id === payload.messageId) {
                    return prev;
                }
                const updated: Conversation = {
                    ...target,
                    updatedAt: createdAt,
                    unreadCount: isFromOther ? (target.unreadCount || 0) + 1 : (target.unreadCount || 0),
                    messages: [
                        {
                            id: payload.messageId,
                            content: payload.content || '',
                            senderId: payload.senderId,
                            read: Boolean(payload.read),
                            createdAt,
                        },
                    ],
                };
                const remaining = prev.filter((_, i) => i !== idx);
                return [updated, ...remaining];
            });

            if (!matchedExisting) {
                fetchConversations(searchQuery);
            }
        };

        const handleRead = (payload: WSPayload) => {
            if (!payload?.conversationId) return;
            setConversations(prev =>
                prev.map(c => {
                    if (c.id !== payload.conversationId) return c;
                    if (payload.readBy === user?.id) {
                        return { ...c, unreadCount: 0 };
                    }
                    const nextMsgs = c.messages?.[0]
                        ? [{ ...c.messages[0], read: true }, ...c.messages.slice(1)]
                        : c.messages;
                    return { ...c, messages: nextMsgs };
                })
            );
        };

        const handleDeleted = (payload: WSPayload) => {
            if (!payload?.conversationId) return;
            fetchConversations(searchQuery);
        };

        chatService.on('CHAT_MESSAGE', handleIncoming);
        chatService.on('MESSAGES_READ', handleRead);
        chatService.on('MESSAGE_DELETED', handleDeleted);
        return () => {
            chatService.off('CHAT_MESSAGE', handleIncoming);
            chatService.off('MESSAGES_READ', handleRead);
            chatService.off('MESSAGE_DELETED', handleDeleted);
        };
    }, [fetchConversations, searchQuery, user?.id]);

    const getOther = (conv: Conversation) =>
        conv.initiatorId === user?.id ? conv.recipient : conv.initiator;

    const displayedConversations = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return conversations;
        return conversations.filter((conv) => {
            const otherName = (getOther(conv)?.name || '').toLowerCase();
            const preview = conv.messages?.[0]
                ? formatChatMessagePreview(conv.messages[0].content).toLowerCase()
                : '';
            const rawMsg = conv.messages?.[0]?.content?.toLowerCase() || '';
            return otherName.includes(q) || preview.includes(q) || rawMsg.includes(q);
        });
    }, [conversations, searchQuery, user?.id]);

    const handleOpenConversation = (conv: Conversation) => {
        if (longPressGuardRef.current || deleteTarget) return;
        if (navLockRef.current) return;
        navLockRef.current = true;
        const other = getOther(conv);
        (router as any).push({
            pathname: '/chat/[conversationId]',
            params: { conversationId: conv.id, otherName: other.name }
        });
        setTimeout(() => { navLockRef.current = false; }, 800);
    };

    const deleteConversation = async (convId: string) => {
        if (!token) return;
        setDeleting(true);
        try {
            const res = await fetch(`${API_URL}/conversations/${convId}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!res.ok) throw new Error('Failed to delete chat');
            setConversations(prev => prev.filter(c => c.id !== convId));
            setDeleteTarget(null);
        } catch (err: any) {
            showAlert('Error', err?.message || 'Could not delete chat.');
        } finally {
            setDeleting(false);
        }
    };

    const confirmDeleteConversation = (conv: Conversation) => {
        longPressGuardRef.current = true;
        setTimeout(() => { longPressGuardRef.current = false; }, 500);
        setDeleteTarget(conv);
    };

    const totalUnreadMsgs = useMemo(
        () => conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0),
        [conversations]
    );

    const renderItem = ({ item }: { item: Conversation }) => {
        const other = getOther(item);
        const lastMsg = item.messages[0];
        const unreadCount = item.unreadCount || 0;
        const hasUnread = unreadCount > 0;
        return (
            <TouchableOpacity
                style={[styles.cardRow, { backgroundColor: colors.surface, borderColor: colors.border }]}
                onPress={() => handleOpenConversation(item)}
                onLongPress={() => confirmDeleteConversation(item)}
                delayLongPress={350}
                activeOpacity={0.9}
            >
                <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => setProfileTarget({ userId: other.id, name: other.name, conversationId: item.id })}
                    style={[styles.avatar, { backgroundColor: item.isBlockedByMe ? colors.placeholder : colors.primary }]}
                >
                    <Text style={styles.avatarText}>{other.name[0].toUpperCase()}</Text>
                </TouchableOpacity>
                <View style={styles.rowContent}>
                    <View style={styles.rowHeader}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, marginRight: 8 }}>
                            <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>{other.name}</Text>
                            {item.muteChat && <BellOff size={14} color={colors.warning} />}
                            {item.isBlockedByMe && (
                                <View style={{ backgroundColor: colors.errorContainer, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 9999 }}>
                                    <Text style={{ color: colors.errorText, fontSize: 10, fontWeight: '700' }}>Blocked</Text>
                                </View>
                            )}
                        </View>
                        <Text style={[styles.time, { color: hasUnread ? colors.primary : colors.textSecondary, fontWeight: hasUnread ? '700' : '400' }]}>
                            {new Date(item.updatedAt).toLocaleDateString()}
                        </Text>
                    </View>
                    {!!item.complaint?.name && (
                        <Text style={[styles.context, { color: colors.secondary }]} numberOfLines={1}>
                            Re: {item.complaint.name}
                        </Text>
                    )}
                    <View style={styles.previewRow}>
                        <Text
                            style={[
                                styles.preview,
                                {
                                    color: hasUnread ? colors.text : colors.textSecondary,
                                    fontWeight: hasUnread ? '600' : '400',
                                    flex: 1,
                                    marginRight: hasUnread ? 8 : 0,
                                },
                            ]}
                            numberOfLines={1}
                        >
                            {lastMsg ? formatChatMessagePreview(lastMsg.content) : 'Start the conversation'}
                        </Text>
                        {hasUnread && (
                            <View style={[styles.unreadBadge, { backgroundColor: colors.primary }]}>
                                <Text style={styles.unreadBadgeText}>
                                    {unreadCount > 99 ? '99+' : unreadCount}
                                </Text>
                            </View>
                        )}
                    </View>
                </View>
                <TouchableOpacity
                    onPress={() => setProfileTarget({ userId: other.id, name: other.name, conversationId: item.id })}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={{ padding: 6 }}
                >
                    <ShieldAlert size={16} color={colors.textSecondary} />
                </TouchableOpacity>
                <TouchableOpacity
                    onPress={() => confirmDeleteConversation(item)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={{ padding: 6 }}
                >
                    <Trash2 size={16} color={colors.textSecondary} />
                </TouchableOpacity>
            </TouchableOpacity>
        );
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={isDesktopWeb ? ['bottom'] : ['top']}>
            {isDesktopWeb ? (
                <DesktopNavbar activeRoute="chat" unreadMessages={totalUnreadMsgs} />
            ) : (
                <View style={[styles.airyHeader, { backgroundColor: colors.background }]}>
                    <View>
                        <Text style={[styles.airyTitle, { color: colors.text }]}>Verified Chats</Text>
                        <Text style={[styles.airySub, { color: colors.textSecondary }]}>Private in-app chats • Phone hidden</Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={[styles.protectedPill, { backgroundColor: colors.secondaryContainer }]}>
                            <ShieldCheck size={14} color={colors.secondaryText} />
                            <Text style={[styles.protectedText, { color: colors.secondaryText }]}>Protected</Text>
                        </View>
                        <TouchableOpacity
                            style={[styles.circleMenuBtn, { backgroundColor: colors.surface }]}
                            onPress={() => setMenuVisible(true)}
                            accessibilityLabel="Open menu"
                        >
                            <Menu size={19} color={colors.text} />
                        </TouchableOpacity>
                    </View>
                </View>
            )}
            <AppMenuModal visible={menuVisible} onClose={() => setMenuVisible(false)} />

            <View style={[styles.bodyContainer, isDesktopWeb && styles.desktopBodyContainer]}>
                {/* Pill Search Box */}
                <View style={styles.searchSection}>
                    <View style={[styles.searchBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <Search size={18} color={colors.primary} />
                        <AppTextInput
                            style={[styles.searchInput, { color: colors.text }]}
                            placeholder="Search messages or users..."
                            value={searchQuery}
                            onChangeText={setSearchQuery}
                            returnKeyType="search"
                        />
                        {!!searchQuery && (
                            <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                <X size={16} color={colors.textSecondary} />
                            </TouchableOpacity>
                        )}
                    </View>
                </View>

                {!token || !user ? (
                    <View style={[styles.emptyCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <MessageCircle size={44} color={colors.primary} />
                        <Text style={[styles.emptyTitle, { color: colors.text }]}>Log In to View Messages</Text>
                        <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                            Sign in to see your chats and message item owners or finders safely in-app.
                        </Text>
                        <TouchableOpacity
                            style={{ marginTop: 8, backgroundColor: colors.primary, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 9999 }}
                            onPress={() => router.push({ pathname: '/auth/login', params: { redirect: '/chat' } } as never)}
                        >
                            <Text style={{ color: '#FFF', fontSize: 15, fontWeight: '700' }}>Log In to Continue</Text>
                        </TouchableOpacity>
                    </View>
                ) : loading ? (
                    <View style={styles.center}><ActivityIndicator color={colors.primary} /></View>
                ) : (
                    <FlatList
                        data={displayedConversations}
                        keyExtractor={i => i.id}
                        renderItem={renderItem}
                        keyboardShouldPersistTaps="handled"
                        contentContainerStyle={[styles.listContent, !isDesktopWeb && { paddingBottom: 112 }]}
                        ListFooterComponent={
                            <View style={[styles.handoffTipBox, { backgroundColor: colors.surfaceVariant }]}>
                                <View style={[styles.handoffIcon, { backgroundColor: colors.surface }]}>
                                    <Handshake size={18} color={colors.primary} />
                                </View>
                                <Text style={[styles.handoffText, { color: colors.textSecondary }]}>
                                    Meet at a safe public spot before handing over items or settling rewards directly.
                                </Text>
                            </View>
                        }
                        ListEmptyComponent={
                            <View style={[styles.emptyCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                <MessageCircle size={44} color={colors.textSecondary} />
                                <Text style={[styles.emptyTitle, { color: colors.text }]}>
                                    {searchQuery.trim() ? 'No matching messages or users' : 'No conversations yet'}
                                </Text>
                                <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                    {searchQuery.trim()
                                        ? 'Try a different user name or message keyword.'
                                        : 'When someone contacts you about a lost or found item, the thread appears here.'}
                                </Text>
                            </View>
                        }
                    />
                )}
            </View>

            <ConfirmModal
                visible={!!deleteTarget}
                title="Delete Chat?"
                message={deleteTarget ? `Do you want to delete your chat with ${getOther(deleteTarget).name}?` : ''}
                confirmText="Delete"
                cancelText="Cancel"
                type="danger"
                loading={deleting}
                onCancel={() => { if (!deleting) setDeleteTarget(null); }}
                onConfirm={() => { if (deleteTarget) deleteConversation(deleteTarget.id); }}
            />

            <UserProfileModal
                visible={!!profileTarget}
                userId={profileTarget?.userId || null}
                fallbackName={profileTarget?.name || 'User'}
                conversationId={profileTarget?.conversationId}
                contextType="CHAT"
                onClose={() => setProfileTarget(null)}
                onStatusChange={(st) => {
                    setConversations(prev => prev.map(c => {
                        const other = getOther(c);
                        if (other.id !== st.userId) return c;
                        return {
                            ...c,
                            isBlockedByMe: st.isBlockedByMe,
                            hasBlockedMe: st.hasBlockedMe,
                            muteChat: st.muteChat,
                            muteCalls: st.muteCalls,
                        };
                    }));
                }}
            />

            <FloatingDock activeTab="chat" unreadMessages={totalUnreadMsgs} />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    airyHeader: {
        paddingHorizontal: 16,
        paddingVertical: 12,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
    },
    airyTitle: {
        fontSize: 23,
        fontWeight: '700',
        letterSpacing: -0.3,
    },
    airySub: {
        fontSize: 12.5,
        marginTop: 2,
    },
    protectedPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        borderRadius: 9999,
        paddingHorizontal: 11,
        paddingVertical: 6,
    },
    protectedText: {
        fontSize: 12,
        fontWeight: '700',
    },
    circleMenuBtn: {
        width: 38,
        height: 38,
        borderRadius: 19,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.06,
        shadowRadius: 8,
        elevation: 2,
    },
    bodyContainer: {
        flex: 1,
        width: '100%',
    },
    desktopBodyContainer: {
        maxWidth: 840,
        alignSelf: 'center',
        paddingTop: 12,
    },
    searchSection: {
        paddingHorizontal: 16,
        paddingBottom: 10,
    },
    searchBox: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        borderWidth: 1,
        borderRadius: 9999,
        paddingHorizontal: 14,
        height: 46,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    searchInput: {
        flex: 1,
        fontSize: 14.5,
        height: '100%',
    },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    listContent: {
        paddingHorizontal: 16,
        paddingTop: 4,
        paddingBottom: 32,
        gap: 10,
    },
    cardRow: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 14,
        borderRadius: 20,
        borderWidth: 1,
        gap: 12,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    avatar: { width: 48, height: 48, borderRadius: 24, justifyContent: 'center', alignItems: 'center' },
    avatarText: { color: '#FFF', fontWeight: 'bold', fontSize: 18 },
    rowContent: { flex: 1, minWidth: 0 },
    rowHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 },
    previewRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 },
    unreadBadge: {
        minWidth: 22,
        height: 22,
        borderRadius: 11,
        paddingHorizontal: 6,
        justifyContent: 'center',
        alignItems: 'center',
    },
    unreadBadgeText: {
        color: '#FFFFFF',
        fontSize: 11,
        fontWeight: '700',
    },
    name: { fontSize: 15.5, fontWeight: '700' },
    time: { fontSize: 12 },
    context: { fontSize: 12, fontWeight: '600' },
    preview: { fontSize: 13.5 },
    emptyCard: {
        marginHorizontal: 16,
        marginTop: 20,
        borderRadius: 22,
        borderWidth: 1,
        alignItems: 'center',
        padding: 28,
        gap: 10,
    },
    emptyTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
    emptyDesc: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
    handoffTipBox: {
        marginTop: 6,
        borderRadius: 20,
        padding: 14,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    handoffIcon: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
    },
    handoffText: {
        flex: 1,
        fontSize: 12.5,
        lineHeight: 18,
    },
});
