import React, { useCallback, useRef, useState } from 'react';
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
    MessageCircle,
    Phone,
    PhoneIncoming,
    PhoneMissed,
    PhoneOutgoing,
} from 'lucide-react-native';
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
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const navLockRef = useRef(false);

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
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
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
                    <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                        {item.otherName || 'User'}
                    </Text>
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
                </View>
            </View>
        );
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
            <View style={[styles.headerBar, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
                <Text style={[styles.headerTitle, { color: colors.text }]}>Call History</Text>
                <Text style={[styles.headerSub, { color: colors.textSecondary }]}>
                    Tap Call or Message to reach back in-app
                </Text>
            </View>

            {loading ? (
                <View style={styles.center}>
                    <ActivityIndicator size="large" color={colors.primary} />
                </View>
            ) : (
                <FlatList
                    data={calls}
                    keyExtractor={(item) => item.id}
                    renderItem={renderItem}
                    contentContainerStyle={styles.list}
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
                            <Text style={[styles.emptyTitle, { color: colors.text }]}>No call history yet</Text>
                            <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                Your in-app incoming, outgoing, and missed calls will appear here.
                            </Text>
                        </View>
                    }
                />
            )}
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    headerBar: { paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1 },
    headerTitle: { fontSize: 20, fontWeight: '800' },
    headerSub: { fontSize: 12, marginTop: 2 },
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
