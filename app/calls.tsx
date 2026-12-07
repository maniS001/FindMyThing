import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    FlatList,
    RefreshControl,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import {
    BellOff,
    MessageCircle,
    Phone,
    PhoneIncoming,
    PhoneMissed,
    PhoneOutgoing,
    Search,
    Trash2,
    X,
} from 'lucide-react-native';
import AppTextInput from '../components/AppTextInput';
import ConfirmModal from '../components/ConfirmModal';
import UserProfileModal from '../components/UserProfileModal';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { showAlert } from '../utils/alert';

interface CallHistoryItem {
    id: string;
    conversationId: string;
    status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'ENDED' | 'MISSED' | string;
    direction: 'incoming' | 'outgoing';
    otherUserId: string;
    otherName: string;
    muteChat?: boolean;
    muteCalls?: boolean;
    isBlockedByMe?: boolean;
    hasBlockedMe?: boolean;
    createdAt: string;
    endedAt?: string | null;
    durationSeconds?: number;
}

function formatDuration(secs: number): string {
    if (!secs || secs <= 0) return '';
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function formatCallTime(iso: string): string {
    const d = new Date(iso);
    return `${d.toLocaleDateString()} • ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

export default function CallHistoryScreen() {
    const { colors } = useTheme();
    const { token } = useAuth();
    const router = useRouter();
    const [calls, setCalls] = useState<CallHistoryItem[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<CallHistoryItem | 'ALL' | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [profileTarget, setProfileTarget] = useState<CallHistoryItem | null>(null);
    const navLockRef = useRef(false);

    const filteredCalls = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return calls;
        return calls.filter((c) => (c.otherName || '').toLowerCase().includes(q));
    }, [calls, searchQuery]);

    const fetchCalls = useCallback(async () => {
        if (!token) {
            setLoading(false);
            setRefreshing(false);
            return;
        }
        try {
            const res = await fetch(`${API_URL}/calls/history`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data)) setCalls(data);
            }
        } catch (err) {
            console.warn('Failed to fetch call history:', err);
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [token]);

    useFocusEffect(
        useCallback(() => {
            navLockRef.current = false;
            fetchCalls();
        }, [fetchCalls])
    );

    const handleOpenAction = (item: CallHistoryItem, mode: 'call' | 'chat') => {
        if (!item.conversationId) {
            showAlert('Unavailable', 'Conversation is unavailable for this call.');
            return;
        }
        if (mode === 'call' && (item.isBlockedByMe || item.hasBlockedMe)) {
            showAlert(
                'Call Unavailable',
                item.isBlockedByMe
                    ? 'You blocked this user. Open their profile to unblock before calling.'
                    : 'You cannot call this user right now.'
            );
            return;
        }
        if (navLockRef.current) return;
        navLockRef.current = true;

        if (mode === 'call') {
            (router as any).push({
                pathname: '/call/[conversationId]',
                params: {
                    conversationId: item.conversationId,
                    otherName: item.otherName || 'User',
                    isInitiator: 'true',
                },
            });
        } else {
            (router as any).push({
                pathname: '/chat/[conversationId]',
                params: {
                    conversationId: item.conversationId,
                    otherName: item.otherName || 'User',
                },
            });
        }
        setTimeout(() => {
            navLockRef.current = false;
        }, 800);
    };

    const handleConfirmDelete = async () => {
        if (!deleteTarget || !token) return;
        setDeleting(true);
        try {
            if (deleteTarget === 'ALL') {
                const res = await fetch(`${API_URL}/calls`, {
                    method: 'DELETE',
                    headers: { Authorization: `Bearer ${token}` },
                });
                if (!res.ok) throw new Error('Failed to clear call history');
                setCalls([]);
            } else {
                const res = await fetch(`${API_URL}/calls/${deleteTarget.id}`, {
                    method: 'DELETE',
                    headers: { Authorization: `Bearer ${token}` },
                });
                if (!res.ok) throw new Error('Failed to delete call');
                setCalls(prev => prev.filter(c => c.id !== deleteTarget.id));
            }
            setDeleteTarget(null);
        } catch (err: any) {
            showAlert('Error', err?.message || 'Could not delete call history.');
        } finally {
            setDeleting(false);
        }
    };

    const renderItem = ({ item }: { item: CallHistoryItem }) => {
        const isMissed = item.status === 'MISSED' || (item.direction === 'incoming' && item.status === 'PENDING');
        const isRejected = item.status === 'REJECTED';
        const statusColor = isMissed ? '#EF4444' : isRejected ? '#F59E0B' : '#10B981';
        const statusLabel = isMissed
            ? (item.direction === 'incoming' ? 'Missed Call' : 'No Answer')
            : isRejected
                ? 'Declined'
                : item.direction === 'incoming'
                    ? 'Incoming'
                    : 'Outgoing';
        const durText = formatDuration(item.durationSeconds || 0);

        return (
            <TouchableOpacity
                activeOpacity={0.9}
                onPress={() => { if (item.otherUserId) setProfileTarget(item); }}
                onLongPress={() => setDeleteTarget(item)}
                delayLongPress={350}
                style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
                <View style={[styles.avatarCircle, { backgroundColor: statusColor + '18' }]}>
                    {isMissed ? (
                        <PhoneMissed size={20} color="#EF4444" />
                    ) : item.direction === 'incoming' ? (
                        <PhoneIncoming size={20} color="#10B981" />
                    ) : (
                        <PhoneOutgoing size={20} color={colors.primary} />
                    )}
                </View>

                <View style={styles.infoCol}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={[styles.name, { color: colors.text, flexShrink: 1 }]} numberOfLines={1}>
                            {item.otherName || 'User'}
                        </Text>
                        {item.muteCalls && <BellOff size={13} color="#F59E0B" />}
                        {item.isBlockedByMe && (
                            <View style={{ backgroundColor: '#EF444420', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 }}>
                                <Text style={{ color: '#EF4444', fontSize: 10, fontWeight: '700' }}>Blocked</Text>
                            </View>
                        )}
                    </View>
                    <View style={styles.metaRow}>
                        <Text style={[styles.statusText, { color: statusColor }]}>{statusLabel}</Text>
                        {!!durText && (
                            <Text style={[styles.metaText, { color: colors.textSecondary }]}>• {durText}</Text>
                        )}
                    </View>
                    <Text style={[styles.timeText, { color: colors.textSecondary }]}>
                        {formatCallTime(item.createdAt)}
                    </Text>
                </View>

                <View style={styles.actionGroup}>
                    <TouchableOpacity
                        style={[styles.iconActionBtn, { backgroundColor: colors.primary + '16', borderColor: colors.primary + '35' }]}
                        onPress={() => handleOpenAction(item, 'chat')}
                    >
                        <MessageCircle size={17} color={colors.primary} />
                    </TouchableOpacity>
                    <TouchableOpacity
                        style={[styles.iconActionBtn, { backgroundColor: '#10B98116', borderColor: '#10B98140' }]}
                        onPress={() => handleOpenAction(item, 'call')}
                    >
                        <Phone size={17} color="#10B981" />
                    </TouchableOpacity>
                    <TouchableOpacity
                        style={[styles.iconActionBtn, { backgroundColor: '#EF444416', borderColor: '#EF444435' }]}
                        onPress={() => setDeleteTarget(item)}
                    >
                        <Trash2 size={16} color="#EF4444" />
                    </TouchableOpacity>
                </View>
            </TouchableOpacity>
        );
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
            <View style={[styles.headerBar, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
                <View style={styles.searchRow}>
                    <View style={[styles.searchBox, { backgroundColor: colors.background, borderColor: colors.border }]}>
                        <Search size={18} color={colors.textSecondary} />
                        <AppTextInput
                            style={[styles.searchInput, { color: colors.text }]}
                            placeholder="Search caller..."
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
                    {calls.length > 0 && (
                        <TouchableOpacity
                            style={[styles.clearAllBtn, { borderColor: '#EF444450', backgroundColor: '#EF444415' }]}
                            onPress={() => setDeleteTarget('ALL')}
                        >
                            <Trash2 size={14} color="#EF4444" />
                            <Text style={styles.clearAllText}>Clear All</Text>
                        </TouchableOpacity>
                    )}
                </View>
            </View>

            {loading ? (
                <View style={styles.center}>
                    <ActivityIndicator size="large" color={colors.primary} />
                </View>
            ) : (
                <FlatList
                    data={filteredCalls}
                    keyExtractor={(item) => item.id}
                    renderItem={renderItem}
                    contentContainerStyle={styles.list}
                    keyboardShouldPersistTaps="handled"
                    refreshControl={
                        <RefreshControl
                            refreshing={refreshing}
                            onRefresh={() => {
                                setRefreshing(true);
                                fetchCalls();
                            }}
                            tintColor={colors.primary}
                        />
                    }
                    ListEmptyComponent={
                        <View style={styles.emptyContainer}>
                            <Phone size={44} color={colors.textSecondary} />
                            <Text style={[styles.emptyTitle, { color: colors.text }]}>
                                {searchQuery.trim() ? 'No matching callers' : 'No call history yet'}
                            </Text>
                            <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                {searchQuery.trim()
                                    ? 'Try searching a different caller name.'
                                    : 'Your in-app incoming, outgoing, and missed calls will appear here.'}
                            </Text>
                        </View>
                    }
                />
            )}

            <ConfirmModal
                visible={!!deleteTarget}
                title={deleteTarget === 'ALL' ? 'Clear All Call History?' : 'Delete Call Entry?'}
                message={
                    deleteTarget === 'ALL'
                        ? 'Do you want to delete all entries from your call history?'
                        : `Do you want to delete this call with ${(deleteTarget as CallHistoryItem | null)?.otherName || 'User'} from your history?`
                }
                confirmText={deleteTarget === 'ALL' ? 'Clear All' : 'Delete'}
                cancelText="Cancel"
                type="danger"
                loading={deleting}
                onCancel={() => { if (!deleting) setDeleteTarget(null); }}
                onConfirm={handleConfirmDelete}
            />

            <UserProfileModal
                visible={!!profileTarget}
                userId={profileTarget?.otherUserId || null}
                fallbackName={profileTarget?.otherName || 'User'}
                conversationId={profileTarget?.conversationId}
                contextType="CALL"
                onClose={() => setProfileTarget(null)}
                onStatusChange={(st) => {
                    setCalls(prev => prev.map(c =>
                        c.otherUserId === st.userId
                            ? {
                                ...c,
                                isBlockedByMe: st.isBlockedByMe,
                                hasBlockedMe: st.hasBlockedMe,
                                muteChat: st.muteChat,
                                muteCalls: st.muteCalls,
                            }
                            : c
                    ));
                }}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    headerBar: { paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1 },
    searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    searchBox: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 12,
        height: 42,
    },
    searchInput: {
        flex: 1,
        fontSize: 15,
        height: '100%',
    },
    clearAllBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 10,
        borderWidth: 1,
    },
    clearAllText: { color: '#EF4444', fontSize: 12, fontWeight: '700' },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    list: { padding: 16, gap: 10 },
    card: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 14,
        borderRadius: 14,
        borderWidth: 1,
        gap: 12,
    },
    avatarCircle: {
        width: 44,
        height: 44,
        borderRadius: 22,
        alignItems: 'center',
        justifyContent: 'center',
    },
    infoCol: { flex: 1 },
    name: { fontSize: 16, fontWeight: '700' },
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
    statusText: { fontSize: 12, fontWeight: '700' },
    metaText: { fontSize: 12 },
    timeText: { fontSize: 11, marginTop: 2 },
    actionGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    iconActionBtn: {
        width: 38,
        height: 38,
        borderRadius: 19,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    emptyContainer: { alignItems: 'center', paddingTop: 72, paddingHorizontal: 32, gap: 10 },
    emptyTitle: { fontSize: 18, fontWeight: '700' },
    emptyDesc: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
});
