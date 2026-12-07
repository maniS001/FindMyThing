import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, FlatList, StyleSheet, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { BellOff, MessageCircle, Search, ShieldAlert, Trash2, X } from 'lucide-react-native';
import AppTextInput from '../../components/AppTextInput';
import ConfirmModal from '../../components/ConfirmModal';
import UserProfileModal from '../../components/UserProfileModal';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { API_URL } from '../../constants/api';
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
    initiator: { id: string; name: string };
    recipient: { id: string; name: string };
    complaint?: { id: string; name: string } | null;
    messages: { content: string; createdAt: string }[];
    updatedAt: string;
}

export default function ChatInbox() {
    const { colors } = useTheme();
    const { user, token } = useAuth();
    const router = useRouter();
    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [loading, setLoading] = useState(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);
    const [deleting, setDeleting] = useState(false);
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

    const renderItem = ({ item }: { item: Conversation }) => {
        const other = getOther(item);
        const lastMsg = item.messages[0];
        return (
            <TouchableOpacity
                style={[styles.row, { borderBottomColor: colors.border }]}
                onPress={() => handleOpenConversation(item)}
                onLongPress={() => confirmDeleteConversation(item)}
                delayLongPress={350}
            >
                <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => setProfileTarget({ userId: other.id, name: other.name, conversationId: item.id })}
                    style={[styles.avatar, { backgroundColor: item.isBlockedByMe ? '#64748B' : '#7C3AED' }]}
                >
                    <Text style={styles.avatarText}>{other.name[0].toUpperCase()}</Text>
                </TouchableOpacity>
                <View style={styles.rowContent}>
                    <View style={styles.rowHeader}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, marginRight: 8 }}>
                            <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>{other.name}</Text>
                            {item.muteChat && <BellOff size={14} color="#F59E0B" />}
                            {item.isBlockedByMe && (
                                <View style={{ backgroundColor: '#EF444420', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 }}>
                                    <Text style={{ color: '#EF4444', fontSize: 10, fontWeight: '700' }}>Blocked</Text>
                                </View>
                            )}
                        </View>
                        <Text style={[styles.time, { color: colors.textSecondary }]}>
                            {new Date(item.updatedAt).toLocaleDateString()}
                        </Text>
                    </View>
                    <Text style={[styles.preview, { color: colors.textSecondary }]} numberOfLines={1}>
                        {lastMsg ? formatChatMessagePreview(lastMsg.content) : 'Start the conversation'}
                    </Text>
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
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
            {/* Search bar right below top Header */}
            <View style={[styles.searchSection, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
                <View style={[styles.searchBox, { backgroundColor: colors.background, borderColor: colors.border }]}>
                    <Search size={18} color={colors.textSecondary} />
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
            {loading ? (
                <View style={styles.center}><ActivityIndicator color={colors.primary} /></View>
            ) : (
                <FlatList
                    data={displayedConversations}
                    keyExtractor={i => i.id}
                    renderItem={renderItem}
                    keyboardShouldPersistTaps="handled"
                    ListEmptyComponent={
                        <View style={styles.emptyContainer}>
                            <MessageCircle size={48} color={colors.textSecondary} />
                            <Text style={[styles.emptyTitle, { color: colors.text }]}>
                                {searchQuery.trim() ? 'No matching messages or users' : 'No conversations yet'}
                            </Text>
                            <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                {searchQuery.trim()
                                    ? 'Try a different user name or message keyword.'
                                    : 'When a Founder messages you about a found item, it will appear here.'}
                            </Text>
                        </View>
                    }
                />
            )}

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
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    searchSection: {
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderBottomWidth: 1,
    },
    searchBox: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 12,
        height: 44,
    },
    searchInput: {
        flex: 1,
        fontSize: 15,
        height: '100%',
    },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    row: { flexDirection: 'row', alignItems: 'center', padding: 16, borderBottomWidth: 1, gap: 14 },
    avatar: { width: 50, height: 50, borderRadius: 25, justifyContent: 'center', alignItems: 'center' },
    avatarText: { color: '#FFF', fontWeight: 'bold', fontSize: 20 },
    rowContent: { flex: 1 },
    rowHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 2 },
    name: { fontSize: 16, fontWeight: '600' },
    time: { fontSize: 12 },
    context: { fontSize: 12, fontWeight: '600', marginBottom: 2 },
    preview: { fontSize: 14 },
    emptyContainer: { flex: 1, alignItems: 'center', paddingTop: 80, paddingHorizontal: 32, gap: 12 },
    emptyTitle: { fontSize: 20, fontWeight: '700' },
    emptyDesc: { fontSize: 15, textAlign: 'center', lineHeight: 22 },
});
