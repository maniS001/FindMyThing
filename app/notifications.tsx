import { useRouter } from 'expo-router';
import { ArrowLeft, Bell, MessageCircle, RefreshCw, X, Phone, PhoneOff } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import FeedbackModal from '../components/FeedbackModal';
import LeadDetailsModal, { LeadRecord } from '../components/LeadDetailsModal';
import PostCallFeedbackModal from '../components/PostCallFeedbackModal';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { useCall } from '../contexts/CallContext';
import { showAlert } from '../utils/alert';
import { clearAllNotifications, deleteNotification, markNotificationRead } from '../store';

interface Notification {
    id: string;
    title: string;
    message: string;
    read: boolean;
    createdAt: string;
    type?: string;
    payload?: string;
    lead?: LeadRecord;
}

export default function NotificationsScreen() {
    const router = useRouter();
    const { colors } = useTheme();
    const { token } = useAuth();
    const { activeCall, endActiveCall, formatDuration, pendingCallFeedback, clearPendingCallFeedback } = useCall();
    const [notifications, setNotifications] = useState<Notification[]>([]);
    const [loading, setLoading] = useState(true);
    const [actionLoading, setActionLoading] = useState(false);
    const [showFeedbackModal, setShowFeedbackModal] = useState(false);
    const [selectedComplaintId, setSelectedComplaintId] = useState<string | null>(null);
    const [leadModalVisible, setLeadModalVisible] = useState(false);
    const [selectedLead, setSelectedLead] = useState<LeadRecord | null>(null);
    const [activeLeadItemId, setActiveLeadItemId] = useState<string | null>(null);
    const [leadFeedbackSaving, setLeadFeedbackSaving] = useState(false);
    const [leadContactLoading, setLeadContactLoading] = useState<string | null>(null);

    useEffect(() => {
        if (token) {
            setLoading(true);
            fetchNotifications();
        } else {
            setLoading(false);
        }
    }, [token]);

    const fetchNotifications = async () => {
        try {
            const response = await fetch(`${API_URL}/notifications`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            if (response.ok) {
                const data = await response.json();
                data.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
                setNotifications(data);

                data.forEach((n: any) => {
                    if (!n.read) {
                        markNotificationRead(n.id, token || '');
                    }
                });
            }
        } catch (error) {
            console.error('Failed to fetch notifications', error);
        } finally {
            setLoading(false);
        }
    };

    const handleClearAll = async () => {
        if (!token) return;
        setLoading(true);
        await clearAllNotifications(token);
        fetchNotifications();
    };

    const handleRemove = async (id: string) => {
        if (!token) return;
        setActionLoading(true);
        await deleteNotification(id, token);
        fetchNotifications();
    };

    const handleMarkResolved = (complaintId: string) => {
        setSelectedComplaintId(complaintId);
        setShowFeedbackModal(true);
    };

    const handleSubmitFeedback = async (rating: number, comment: string) => {
        if (!selectedComplaintId) return;
        setActionLoading(true);
        try {
            const response = await fetch(`${API_URL}/complaints/${selectedComplaintId}/resolve`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ rating, comment }),
            });
            if (!response.ok) throw new Error('Failed to resolve');
            setShowFeedbackModal(false);
            showAlert('Success', 'Marked as resolved! Thank you for your feedback.');
            fetchNotifications(); // Refresh to update status
        } catch (error) {
            showAlert('Error', 'Failed to mark as resolved.');
        } finally {
            setActionLoading(false);
        }
    };

    const handleRaiseAgain = async (complaintId: string) => {
        setActionLoading(true);
        try {
            const response = await fetch(`${API_URL}/complaints/${complaintId}`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    status: 'OPEN',
                    reopenReason: 'Reopened by victim from notifications'
                }),
            });
            if (!response.ok) throw new Error('Failed to reopen');
            showAlert('Success', 'Complaint reopened successfully.');
            fetchNotifications(); // Refresh to update status
        } catch (error) {
            showAlert('Error', 'Failed to reopen complaint.');
        } finally {
            setActionLoading(false);
        }
    };

    const startLeadContact = async (lead: LeadRecord, mode: 'chat' | 'call') => {
        const founderId = lead?.item?.userId;
        const founderName = lead?.item?.founderName || 'Founder';
        if (!founderId || !token) {
            showAlert('Unavailable', 'Founder contact is unavailable in-app.');
            return;
        }
        setLeadContactLoading(`${lead.itemId}:${mode}`);
        try {
            const res = await fetch(`${API_URL}/conversations`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ recipientId: founderId }),
            });
            const conv = await res.json();
            if (!res.ok || !conv?.id) throw new Error(conv?.error || 'Could not start conversation');
            setLeadModalVisible(false);
            if (mode === 'call') {
                setActiveLeadItemId(lead.itemId);
                (router as any).push({
                    pathname: '/call/[conversationId]',
                    params: { conversationId: conv.id, otherName: founderName, isInitiator: 'true' },
                });
            } else {
                (router as any).push({
                    pathname: '/chat/[conversationId]',
                    params: { conversationId: conv.id, otherName: founderName },
                });
            }
        } catch (e: any) {
            showAlert('Error', e?.message || `Failed to start ${mode}`);
        } finally {
            setLeadContactLoading(null);
        }
    };

    const handleLeadCallFeedback = async (feedback: string) => {
        if (!activeLeadItemId || !token) {
            clearPendingCallFeedback();
            setActiveLeadItemId(null);
            return;
        }
        setLeadFeedbackSaving(true);
        try {
            await fetch(`${API_URL}/items/${activeLeadItemId}/lead-feedback`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ feedback }),
            });
            fetchNotifications();
        } catch (err) {
            console.warn('Failed to save lead call feedback:', err);
        } finally {
            setLeadFeedbackSaving(false);
            clearPendingCallFeedback();
            setActiveLeadItemId(null);
        }
    };

    const renderItem = ({ item }: { item: Notification }) => {
        let payload: any = {};
        try {
            payload = item.payload ? JSON.parse(item.payload) : {};
        } catch (e) {
            console.error('Error parsing notification payload', e);
        }

        const isClaimRequest = item.type === 'CLAIM_REQUEST';
        const complaintStatus = payload.complaintStatus;
        const isResolved = complaintStatus === 'RESOLVED';
        const isClosed = complaintStatus === 'CLOSED';
        const isOpen = complaintStatus === 'OPEN' || complaintStatus === 'NOTIFIED' || !complaintStatus;

        const handleClaim = () => {
            router.push({
                pathname: '/victim/verify-notification',
                params: {
                    payload: item.payload,
                    notificationId: item.id
                }
            });
        };

        const handleViewComplaint = () => {
            if (payload.complaintId) {
                router.push({
                    pathname: '/founder/complaint-detail',
                    params: { id: payload.complaintId }
                });
            }
        };

        const handleViewItem = () => {
            if (payload.itemId) {
                router.push(`/victim/claim/${payload.itemId}`);
            }
        };

        const resolveConversationAndOpen = async (mode: 'chat' | 'call') => {
            try {
                let convId = payload.conversationId;
                const peerName = payload.senderName || 'User';
                if (!convId && payload.senderId && token) {
                    const res = await fetch(`${API_URL}/conversations`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                        body: JSON.stringify({ recipientId: payload.senderId }),
                    });
                    const conv = await res.json();
                    if (res.ok && conv?.id) convId = conv.id;
                }
                if (!convId) {
                    if (mode === 'chat') router.push('/chat' as never);
                    else router.push('/calls' as never);
                    return;
                }
                if (mode === 'call') {
                    (router as any).push({
                        pathname: '/call/[conversationId]',
                        params: { conversationId: convId, otherName: peerName, isInitiator: 'true' },
                    });
                } else {
                    (router as any).push({
                        pathname: '/chat/[conversationId]',
                        params: { conversationId: convId, otherName: peerName },
                    });
                }
            } catch {
                showAlert('Unavailable', 'Could not start conversation.');
            }
        };

        const handleOpenChat = () => resolveConversationAndOpen('chat');
        const handleCallBack = () => resolveConversationAndOpen('call');

        const handleOpenUrl = () => {
            if (payload.communityId) {
                router.push(
                    item.type === 'JOIN_REQUEST'
                        ? ('/account/communities' as never)
                        : (`/account/community/${payload.communityId}` as never)
                );
            } else if (payload.organizationId) {
                router.push('/account/organizations' as never);
            } else if (payload.itemId) {
                router.push(`/victim/claim/${payload.itemId}` as never);
            } else if (payload.url) {
                router.push(payload.url as never);
            }
        };

        // Determine notification type for founder notifications
        const isFounderNotification = item.type === 'COMPLAINT_CLOSED' ||
            item.type === 'COMPLAINT_REOPENED' ||
            item.type === 'ITEM_RECOVERED';

        const getIconColor = () => {
            if (item.type === 'ITEM_RECOVERED' || item.type === 'COMMUNITY_ADDED' || isResolved) return '#10B981';
            if (item.type === 'COMPLAINT_CLOSED' || item.type === 'JOIN_REQUEST') return '#F59E0B';
            if (item.type === 'COMPLAINT_REOPENED' || item.type === 'ORG_UPDATED') return colors.primary;
            if (item.type === 'CHAT_MESSAGE') return '#3B82F6';
            if (item.type === 'MISSED_CALL') return '#EF4444';
            if (item.type === 'INCOMING_CALL') return '#10B981';
            if (item.type === 'ITEM_CLAIMED') return '#8B5CF6';
            return colors.primary;
        };

        const getTypeBadge = () => {
            switch (item.type) {
                case 'ITEM_RECOVERED':
                    return { text: '✓ RECOVERED', color: '#10B981' };
                case 'ITEM_CLAIMED':
                    return { text: 'CLAIMED', color: '#8B5CF6' };
                case 'COMPLAINT_CLOSED':
                    return { text: 'CLOSED', color: '#F59E0B' };
                case 'COMPLAINT_REOPENED':
                    return { text: 'REOPENED', color: colors.primary };
                case 'CHAT_MESSAGE':
                    return { text: 'MESSAGE', color: '#3B82F6' };
                case 'MISSED_CALL':
                    return { text: 'MISSED CALL', color: '#EF4444' };
                case 'INCOMING_CALL':
                    return { text: 'CALL', color: '#10B981' };
                case 'COMMUNITY_ADDED':
                    return { text: 'COMMUNITY', color: '#10B981' };
                case 'JOIN_REQUEST':
                    return { text: 'JOIN REQUEST', color: '#F59E0B' };
                case 'ORG_UPDATED':
                    return { text: 'ORGANIZATION', color: colors.primary };
                default:
                    return null;
            }
        };

        const typeBadge = getTypeBadge();

        return (
            <View style={[styles.notificationItem, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <TouchableOpacity style={styles.removeBtn} onPress={() => handleRemove(item.id)}>
                    <X size={16} color={colors.textSecondary} />
                </TouchableOpacity>
                <View style={[styles.iconContainer, { backgroundColor: getIconColor() + '20' }]}>
                    <Bell size={20} color={getIconColor()} />
                </View>
                <View style={styles.contentContainer}>
                    <View style={styles.titleRow}>
                        <Text style={[styles.title, { color: colors.text, flex: 1 }]} numberOfLines={1}>{item.title}</Text>
                        {typeBadge && (
                            <View style={[styles.typeBadge, { backgroundColor: typeBadge.color + '20' }]}>
                                <Text style={[styles.typeBadgeText, { color: typeBadge.color }]}>{typeBadge.text}</Text>
                            </View>
                        )}
                    </View>
                    <Text style={[styles.message, { color: colors.textSecondary }]}>{item.message}</Text>
                    <Text style={[styles.date, { color: colors.textSecondary }]}>
                        {new Date(item.createdAt).toLocaleDateString()}
                    </Text>
                    {item.lead?.callFeedback ? (
                        <Text style={{ fontSize: 12, fontWeight: '600', color: '#059669', marginTop: 4 }}>
                            • {item.lead.callFeedback}
                        </Text>
                    ) : null}

                    {(isClaimRequest || item.type === 'AREA_ALERT' || item.type === 'MATCH_ALERT' || item.type === 'CHAT_MESSAGE' || item.type === 'INCOMING_CALL' || item.type === 'MISSED_CALL' || item.type === 'COMMUNITY_ADDED' || item.type === 'JOIN_REQUEST' || item.type === 'ORG_UPDATED' || Boolean(item.lead)) && (
                        <View style={styles.actionsContainer}>
                            {isClaimRequest && isResolved ? (
                                <View style={[styles.recoveredBadge, { backgroundColor: '#10B981' + '20' }]}>
                                    <Text style={[styles.recoveredText, { color: '#10B981' }]}>✓ Recovered</Text>
                                </View>
                            ) : isClaimRequest && isClosed ? (
                                <View style={styles.buttonRow}>
                                    <TouchableOpacity
                                        style={[styles.actionButton, { backgroundColor: colors.primary }]}
                                        onPress={() => handleRaiseAgain(payload.complaintId)}
                                        disabled={actionLoading}
                                    >
                                        <RefreshCw size={14} color="#FFF" />
                                        <Text style={styles.actionButtonText}>Raise Again</Text>
                                    </TouchableOpacity>
                                    {item.lead && (
                                        <TouchableOpacity
                                            style={[styles.actionButton, { backgroundColor: colors.primary + '15', borderWidth: 1, borderColor: colors.primary }]}
                                            onPress={() => { setSelectedLead(item.lead!); setLeadModalVisible(true); }}
                                        >
                                            <Text style={[styles.actionButtonText, { color: colors.primary }]}>Leads</Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            ) : isClaimRequest ? (
                                <View style={styles.buttonRow}>
                                    {!item.lead?.verified && (
                                        <TouchableOpacity
                                            style={[styles.claimButton, { backgroundColor: colors.primary, marginTop: 0 }]}
                                            onPress={handleClaim}
                                        >
                                            <Text style={styles.claimButtonText}>Verify & Claim</Text>
                                        </TouchableOpacity>
                                    )}
                                    {item.lead && (
                                        <TouchableOpacity
                                            style={[
                                                styles.claimButton,
                                                item.lead.verified
                                                    ? { backgroundColor: '#10B981', marginTop: 0 }
                                                    : { backgroundColor: colors.primary + '15', borderWidth: 1, borderColor: colors.primary, marginTop: 0 }
                                            ]}
                                            onPress={() => { setSelectedLead(item.lead!); setLeadModalVisible(true); }}
                                        >
                                            <Text style={[styles.claimButtonText, !item.lead.verified && { color: colors.primary }]}>
                                                {item.lead.verified ? 'Lead • Follow Up' : 'Leads'}
                                            </Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            ) : item.type === 'AREA_ALERT' ? (
                                <TouchableOpacity
                                    style={[styles.claimButton, { backgroundColor: colors.primary, marginTop: 8 }]}
                                    onPress={payload.itemId ? handleViewItem : handleViewComplaint}
                                >
                                    <Text style={styles.claimButtonText}>{payload.itemId ? 'View Item' : 'View Complaint'}</Text>
                                </TouchableOpacity>
                            ) : item.type === 'MATCH_ALERT' ? (
                                <View style={styles.buttonRow}>
                                    {!item.lead?.verified && (
                                        <TouchableOpacity
                                            style={[styles.claimButton, { backgroundColor: colors.primary, marginTop: 0 }]}
                                            onPress={handleViewItem}
                                        >
                                            <Text style={styles.claimButtonText}>Claim now</Text>
                                        </TouchableOpacity>
                                    )}
                                    {item.lead && (
                                        <TouchableOpacity
                                            style={[
                                                styles.claimButton,
                                                item.lead.verified
                                                    ? { backgroundColor: '#10B981', marginTop: 0 }
                                                    : { backgroundColor: colors.primary + '15', borderWidth: 1, borderColor: colors.primary, marginTop: 0 }
                                            ]}
                                            onPress={() => { setSelectedLead(item.lead!); setLeadModalVisible(true); }}
                                        >
                                            <Text style={[styles.claimButtonText, !item.lead.verified && { color: colors.primary }]}>
                                                {item.lead.verified ? 'Lead • Follow Up' : 'Leads'}
                                            </Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            ) : (item.type === 'CHAT_MESSAGE' || item.type === 'INCOMING_CALL' || item.type === 'MISSED_CALL') ? (
                                <View style={styles.buttonRow}>
                                    <TouchableOpacity
                                        style={[styles.actionButton, { backgroundColor: '#3B82F6' }]}
                                        onPress={handleOpenChat}
                                    >
                                        <MessageCircle size={14} color="#FFF" />
                                        <Text style={styles.actionButtonText}>Chat</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[styles.actionButton, { backgroundColor: '#10B981' }]}
                                        onPress={handleCallBack}
                                    >
                                        <Phone size={14} color="#FFF" />
                                        <Text style={styles.actionButtonText}>Call Back</Text>
                                    </TouchableOpacity>
                                </View>
                            ) : (item.type === 'COMMUNITY_ADDED' || item.type === 'JOIN_REQUEST' || item.type === 'ORG_UPDATED') ? (
                                <TouchableOpacity
                                    style={[styles.claimButton, { backgroundColor: colors.primary, marginTop: 8 }]}
                                    onPress={handleOpenUrl}
                                >
                                    <Text style={styles.claimButtonText}>
                                        {item.type === 'JOIN_REQUEST' ? 'Review Requests' : item.type === 'ORG_UPDATED' ? 'View Organizations' : 'Open Community'}
                                    </Text>
                                </TouchableOpacity>
                            ) : null}
                        </View>
                    )}
                </View>
                {!item.read && (
                    <View style={[styles.dot, { backgroundColor: colors.primary }]} />
                )}
            </View>
        );
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
            <FeedbackModal
                visible={showFeedbackModal}
                onClose={() => setShowFeedbackModal(false)}
                onSubmit={handleSubmitFeedback}
                loading={actionLoading}
            />

            <LeadDetailsModal
                visible={leadModalVisible}
                title="Lead Follow Up"
                leads={selectedLead ? [selectedLead] : []}
                contactLoadingKey={leadContactLoading}
                onClose={() => setLeadModalVisible(false)}
                onContact={startLeadContact}
                onClaim={(lead) => {
                    setLeadModalVisible(false);
                    const matchingNotif = notifications.find(n => n.id === lead.notificationId);
                    if (matchingNotif?.type === 'CLAIM_REQUEST' && matchingNotif.payload) {
                        router.push({
                            pathname: '/victim/verify-notification',
                            params: { payload: matchingNotif.payload, notificationId: matchingNotif.id },
                        });
                    } else {
                        router.push(`/victim/claim/${lead.itemId}`);
                    }
                }}
            />

            <PostCallFeedbackModal
                visible={Boolean(pendingCallFeedback && activeLeadItemId)}
                otherName={pendingCallFeedback?.otherName}
                loading={leadFeedbackSaving}
                onSelectFeedback={handleLeadCallFeedback}
                onClose={() => {
                    clearPendingCallFeedback();
                    setActiveLeadItemId(null);
                }}
            />

            <View style={[styles.header, { borderBottomColor: colors.border }]}>
                <TouchableOpacity
                    onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
                    style={styles.backButton}
                >
                    <ArrowLeft size={24} color={colors.text} />
                </TouchableOpacity>
                <Text style={[styles.headerTitle, { color: colors.text }]}>Notifications</Text>
                <TouchableOpacity onPress={handleClearAll} style={styles.clearAllButton}>
                    <Text style={{ color: colors.primary, fontWeight: '600' }}>Clear All</Text>
                </TouchableOpacity>
            </View>

            {/* Active Ongoing Call Card (Instagram style in notifications) */}
            {activeCall && (activeCall.status === 'active' || activeCall.status === 'connecting') && (
                <View style={styles.activeCallBanner}>
                    <View style={styles.activeCallTop}>
                        <View style={styles.activeCallIconCircle}>
                            <Phone size={18} color="#FFF" />
                        </View>
                        <View style={{ flex: 1 }}>
                            <Text style={styles.activeCallTitle} numberOfLines={1}>
                                In-App Call with {activeCall.otherName}
                            </Text>
                            <Text style={styles.activeCallTime}>
                                {activeCall.status === 'active' ? `Ongoing • ${formatDuration(activeCall.duration)}` : 'Connecting...'}
                            </Text>
                        </View>
                    </View>
                    <View style={styles.activeCallBtns}>
                        <TouchableOpacity
                            style={styles.activeCallReturnButton}
                            onPress={() => router.push({
                                pathname: '/call/[conversationId]',
                                params: {
                                    conversationId: activeCall.conversationId,
                                    otherName: activeCall.otherName,
                                    isInitiator: String(activeCall.isInitiator),
                                    incomingSdp: activeCall.incomingSdp || ''
                                }
                            })}
                        >
                            <Text style={styles.activeCallReturnBtnText}>Return to Call</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={styles.activeCallCutButton}
                            onPress={endActiveCall}
                        >
                            <PhoneOff size={16} color="#FFF" />
                            <Text style={styles.activeCallCutBtnText}>Cut Call</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            )}

            {!token ? (
                <View style={[styles.center, { paddingHorizontal: 28 }]}>
                    <Bell size={48} color={colors.primary} />
                    <Text style={[styles.emptyText, { color: colors.text, fontWeight: '700' }]}>
                        Login to View Notifications
                    </Text>
                    <Text style={{ color: colors.textSecondary, textAlign: 'center', fontSize: 14 }}>
                        Sign in to see match alerts, community updates, and call or message notifications.
                    </Text>
                    <TouchableOpacity
                        style={{ backgroundColor: colors.primary, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12 }}
                        onPress={() => router.push({ pathname: '/auth/login', params: { redirect: '/notifications' } } as never)}
                    >
                        <Text style={{ color: '#FFF', fontSize: 15, fontWeight: '700' }}>Login to Continue</Text>
                    </TouchableOpacity>
                </View>
            ) : loading ? (
                <View style={styles.center}>
                    <ActivityIndicator size="large" color={colors.primary} />
                </View>
            ) : notifications.length === 0 ? (
                <View style={styles.center}>
                    <Bell size={48} color={colors.textSecondary} />
                    <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                        No notifications yet
                    </Text>
                </View>
            ) : (
                <FlatList
                    data={notifications}
                    renderItem={renderItem}
                    keyExtractor={item => item.id}
                    contentContainerStyle={styles.list}
                />
            )}
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: 16,
        borderBottomWidth: 1,
    },
    backButton: {
        padding: 8,
    },
    headerTitle: {
        fontSize: 20,
        fontWeight: 'bold',
    },
    center: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        gap: 16,
    },
    emptyText: {
        fontSize: 16,
    },
    list: {
        padding: 16,
        gap: 10,
        maxWidth: 840,
        width: '100%',
        alignSelf: 'center',
    },
    notificationItem: {
        flexDirection: 'row',
        padding: 14,
        borderRadius: 20,
        borderWidth: 1,
        marginBottom: 10,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 14,
        elevation: 2,
    },
    iconContainer: {
        width: 38,
        height: 38,
        borderRadius: 19,
        justifyContent: 'center',
        alignItems: 'center',
    },
    contentContainer: {
        flex: 1,
        marginLeft: 12,
        gap: 3,
    },
    title: {
        fontSize: 14.5,
        fontWeight: '700',
    },
    message: {
        fontSize: 12.5,
        lineHeight: 18,
    },
    date: {
        fontSize: 11,
        marginTop: 4,
    },
    actionsContainer: {
        marginTop: 10,
    },
    buttonRow: {
        flexDirection: 'row',
        gap: 8,
    },
    actionButton: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 9999,
        gap: 6,
    },
    actionButtonText: {
        color: '#FFFFFF',
        fontWeight: '600',
        fontSize: 12,
    },
    dot: {
        width: 8,
        height: 8,
        borderRadius: 4,
        marginTop: 6,
    },
    claimButton: {
        alignSelf: 'flex-start',
        paddingHorizontal: 14,
        paddingVertical: 7,
        borderRadius: 9999,
    },
    claimButtonText: {
        color: '#FFFFFF',
        fontWeight: '600',
        fontSize: 12.5,
    },
    recoveredBadge: {
        alignSelf: 'flex-start',
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 8,
    },
    recoveredText: {
        fontWeight: '600',
        fontSize: 14,
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    typeBadge: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
    },
    typeBadgeText: {
        fontSize: 10,
        fontWeight: '700',
    },
    removeBtn: {
        position: 'absolute',
        top: 2,
        right: 2,
        padding: 8,
        zIndex: 10,
    },
    clearAllButton: {
        padding: 8,
    },
    activeCallBanner: {
        marginHorizontal: 16,
        marginTop: 12,
        marginBottom: 8,
        backgroundColor: '#10B981',
        borderRadius: 16,
        padding: 14,
        shadowColor: '#10B981',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.3,
        shadowRadius: 8,
        elevation: 6,
    },
    activeCallTop: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    activeCallIconCircle: {
        width: 38,
        height: 38,
        borderRadius: 19,
        backgroundColor: 'rgba(255, 255, 255, 0.25)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    activeCallTitle: {
        color: '#FFFFFF',
        fontSize: 15,
        fontWeight: '700',
    },
    activeCallTime: {
        color: 'rgba(255, 255, 255, 0.9)',
        fontSize: 13,
        fontWeight: '600',
        marginTop: 2,
    },
    activeCallBtns: {
        flexDirection: 'row',
        gap: 10,
        marginTop: 12,
    },
    activeCallReturnButton: {
        flex: 1,
        backgroundColor: 'rgba(255, 255, 255, 0.25)',
        paddingVertical: 10,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
    },
    activeCallReturnBtnText: {
        color: '#FFFFFF',
        fontWeight: '700',
        fontSize: 13,
    },
    activeCallCutButton: {
        flex: 1,
        backgroundColor: '#EF4444',
        paddingVertical: 10,
        borderRadius: 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
    },
    activeCallCutBtnText: {
        color: '#FFFFFF',
        fontWeight: '700',
        fontSize: 13,
    },
});
