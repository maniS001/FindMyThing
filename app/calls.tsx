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
    CheckCircle2,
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
import PostCallFeedbackModal from '../components/PostCallFeedbackModal';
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
    complaintId?: string;
    complaintName?: string;
    complaintStatus?: string;
    linkedItemId?: string;
    founderFeedback?: string;
    victimReaction?: string;
    callRole?: string;
    founderStats?: {
        totalCalls: number;
        helpfulCount: number;
        notMatchCount: number;
        suspiciousCount: number;
    };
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
    const [feedbackTarget, setFeedbackTarget] = useState<CallHistoryItem | null>(null);
    const [feedbackSaving, setFeedbackSaving] = useState(false);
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
                    {!!item.complaintName && (
                        <Text style={[styles.itemTagText, { color: colors.primary }]} numberOfLines={1}>
                            Item: {item.complaintName}
                        </Text>
                    )}
                    {!!item.founderFeedback && (
                        <Text style={[styles.feedbackTagText, { color: item.founderFeedback === 'ITEM_OWNER_FOUND' ? '#10B981' : '#EF4444' }]}>
                            Founder: {item.founderFeedback === 'ITEM_OWNER_FOUND' ? 'Item Owner Found' : 'Not an Owner'}
                        </Text>
                    )}
                    {!!item.victimReaction && (
                        <Text style={[styles.feedbackTagText, { color: item.victimReaction === 'CONFIRMED_HELPFUL' ? '#10B981' : item.victimReaction === 'SUSPICIOUS' ? '#EF4444' : '#F59E0B' }]}>
                            Owner: {item.victimReaction === 'CONFIRMED_HELPFUL' ? 'Confirmed Helpful' : item.victimReaction === 'NOT_MY_ITEM' ? 'Wrong Item / Not Mine' : 'Flagged Suspicious'}
                        </Text>
                    )}
                    {item.founderStats && item.direction === 'incoming' && item.founderStats.totalCalls > 0 && (
                        <Text style={[styles.timeText, { color: colors.textSecondary }]}>
                            Founder track: {item.founderStats.helpfulCount} helpful • {item.founderStats.suspiciousCount} flagged
                        </Text>
                    )}
                    {item.callRole === 'FOUNDER_TO_VICTIM' && item.complaintId && (
                        <TouchableOpacity
                            style={[styles.rateCallPill, { borderColor: colors.primary + '55', backgroundColor: colors.primary + '12' }]}
                            onPress={() => setFeedbackTarget(item)}
                        >
                            <CheckCircle2 size={13} color={colors.primary} />
                            <Text style={{ color: colors.primary, fontSize: 11, fontWeight: '700' }}>
                                {item.direction === 'outgoing'
                                    ? (item.founderFeedback ? 'Update Outcome' : 'Mark Owner Found / Not')
                                    : (item.victimReaction ? 'Update Reaction' : 'Rate Founder Call')}
                            </Text>
                        </TouchableOpacity>
                    )}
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

            {!token ? (
                <View style={styles.emptyContainer}>
                    <Phone size={48} color={colors.primary} />
                    <Text style={[styles.emptyTitle, { color: colors.text }]}>Login to View Call History</Text>
                    <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                        Sign in to see your incoming, outgoing, and missed in-app voice calls.
                    </Text>
                    <TouchableOpacity
                        style={[styles.loginGateBtn, { backgroundColor: colors.primary }]}
                        onPress={() => router.push({ pathname: '/auth/login', params: { redirect: '/calls' } } as never)}
                    >
                        <Text style={styles.loginGateBtnText}>Login to Continue</Text>
                    </TouchableOpacity>
                </View>
            ) : loading ? (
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

            <PostCallFeedbackModal
                visible={!!feedbackTarget}
                mode={feedbackTarget?.direction === 'outgoing' ? 'FOUNDER_TO_VICTIM' : 'VICTIM_ON_FOUNDER'}
                otherName={feedbackTarget?.otherName}
                complaintName={feedbackTarget?.complaintName}
                loading={feedbackSaving}
                onClose={() => { if (!feedbackSaving) setFeedbackTarget(null); }}
                onSelectFeedback={async (choice) => {
                    if (!feedbackTarget || !token) return;
                    setFeedbackSaving(true);
                    try {
                        const isFounderSide = feedbackTarget.direction === 'outgoing';
                        const res = await fetch(`${API_URL}/calls/${feedbackTarget.id}/feedback`, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                Authorization: `Bearer ${token}`,
                            },
                            body: JSON.stringify(
                                isFounderSide
                                    ? { founderFeedback: choice }
                                    : { victimReaction: choice }
                            ),
                        });
                        if (res.ok) {
                            setCalls(prev => prev.map(c => c.id === feedbackTarget.id
                                ? {
                                    ...c,
                                    ...(isFounderSide ? { founderFeedback: choice } : { victimReaction: choice }),
                                }
                                : c));
                        }
                    } catch {
                    } finally {
                        setFeedbackSaving(false);
                        setFeedbackTarget(null);
                    }
                }}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    headerBar: { paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1 },
    searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    searchBox: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        borderWidth: 1,
        borderRadius: 9999,
        paddingHorizontal: 13,
        height: 42,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.04,
        shadowRadius: 10,
        elevation: 1,
    },
    searchInput: {
        flex: 1,
        fontSize: 13,
        height: '100%',
    },
    clearAllBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 11,
        paddingVertical: 7,
        borderRadius: 9999,
        borderWidth: 1,
    },
    clearAllText: { color: '#EF4444', fontSize: 11, fontWeight: '700' },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    list: { padding: 16, gap: 10, maxWidth: 840, width: '100%', alignSelf: 'center' },
    card: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 13,
        borderRadius: 20,
        borderWidth: 1,
        gap: 11,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    avatarCircle: {
        width: 44,
        height: 44,
        borderRadius: 22,
        alignItems: 'center',
        justifyContent: 'center',
    },
    infoCol: { flex: 1 },
    name: { fontSize: 14.5, fontWeight: '700' },
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
    statusText: { fontSize: 11, fontWeight: '700' },
    metaText: { fontSize: 11.5 },
    timeText: { fontSize: 10.5, marginTop: 2 },
    actionGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    iconActionBtn: {
        width: 36,
        height: 36,
        borderRadius: 18,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    emptyContainer: { alignItems: 'center', paddingTop: 72, paddingHorizontal: 32, gap: 10 },
    emptyTitle: { fontSize: 18, fontWeight: '700' },
    emptyDesc: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
    itemTagText: { fontSize: 11, fontWeight: '600', marginTop: 3 },
    feedbackTagText: { fontSize: 10.5, fontWeight: '700', marginTop: 2 },
    rateCallPill: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        gap: 5,
        marginTop: 6,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 9999,
        borderWidth: 1,
    },
    loginGateBtn: {
        marginTop: 10,
        paddingHorizontal: 24,
        paddingVertical: 11,
        borderRadius: 9999,
    },
    loginGateBtnText: { color: '#FFF', fontSize: 13.5, fontWeight: '700' },
});
