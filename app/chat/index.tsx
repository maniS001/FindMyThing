import React, { useCallback, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, FlatList, StyleSheet, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { MessageCircle, Trash2 } from 'lucide-react-native';
import ConfirmModal from '../../components/ConfirmModal';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { API_URL } from '../../constants/api';
import { formatChatMessagePreview } from '../../utils/chatMessagePayload';
import { showAlert } from '../../utils/alert';


interface Conversation {
    id: string;
    initiatorId: string;
    recipientId: string;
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
    const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);
    const [deleting, setDeleting] = useState(false);
    const navLockRef = useRef(false);
    const longPressGuardRef = useRef(false);

    const fetchConversations = useCallback(() => {
        if (!token) return;
        fetch(`${API_URL}/conversations`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => r.json())
            .then(data => { if (Array.isArray(data)) setConversations(data); })
            .finally(() => setLoading(false));
    }, [token]);

    useFocusEffect(
        useCallback(() => {
            navLockRef.current = false;
            fetchConversations();
        }, [fetchConversations])
    );

    const getOther = (conv: Conversation) =>
        conv.initiatorId === user?.id ? conv.recipient : conv.initiator;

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
                <View style={[styles.avatar, { backgroundColor: '#7C3AED' }]}>
                    <Text style={styles.avatarText}>{other.name[0].toUpperCase()}</Text>
                </View>
                <View style={styles.rowContent}>
                    <View style={styles.rowHeader}>
                        <Text style={[styles.name, { color: colors.text }]}>{other.name}</Text>
                        <Text style={[styles.time, { color: colors.textSecondary }]}>
                            {new Date(item.updatedAt).toLocaleDateString()}
                        </Text>
                    </View>
                    <Text style={[styles.preview, { color: colors.textSecondary }]} numberOfLines={1}>
                        {lastMsg ? formatChatMessagePreview(lastMsg.content) : 'Start the conversation'}
                    </Text>
                </View>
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
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
            <View style={[styles.headerBar, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}><Text style={[styles.headerTitle, { color: colors.text }]}>Messages</Text></View>
            {loading ? (
                <View style={styles.center}><ActivityIndicator color={colors.primary} /></View>
            ) : (
                <FlatList
                    data={conversations}
                    keyExtractor={i => i.id}
                    renderItem={renderItem}
                    ListEmptyComponent={
                        <View style={styles.emptyContainer}>
                            <MessageCircle size={48} color={colors.textSecondary} />
                            <Text style={[styles.emptyTitle, { color: colors.text }]}>No conversations yet</Text>
                            <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                When a Founder messages you about a found item, it will appear here.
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
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    headerBar: { padding: 20, borderBottomWidth: 1 },
    headerTitle: { fontSize: 22, fontWeight: '800' },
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
