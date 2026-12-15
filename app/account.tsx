import { useFocusEffect, useRouter } from 'expo-router';
import {
    AlertCircle,
    ArrowLeft,
    Bell,
    BookOpen,
    Building2,
    CheckCircle,
    Edit2,
    FileText,
    Handshake,
    HelpCircle,
    LogOut,
    Menu,
    Package,
    Phone,
    RefreshCw,
    Settings,
    ShieldCheck,
    Star,
    Users,
    XCircle,
} from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppMenuModal from '../components/AppMenuModal';
import ConfirmModal from '../components/ConfirmModal';
import DesktopNavbar from '../components/DesktopNavbar';
import FeedbackModal from '../components/FeedbackModal';
import FloatingDock from '../components/FloatingDock';
import LeadDetailsModal, { LeadRecord } from '../components/LeadDetailsModal';
import PostCallFeedbackModal from '../components/PostCallFeedbackModal';
import ReasonModal from '../components/ReasonModal';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useCall } from '../contexts/CallContext';
import { useTheme } from '../contexts/ThemeContext';
import { getNotifications, Notification, updateComplaintStatus } from '../store';
import { showAlert } from '../utils/alert';

export default function AccountScreen() {
    const router = useRouter();
    const { colors } = useTheme();
    const { user, logout, token } = useAuth();
    const { width } = useWindowDimensions();
    const isDesktopWeb = Platform.OS === 'web' && width >= 960;
    const { pendingCallFeedback, clearPendingCallFeedback } = useCall();
    const [profile, setProfile] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [activeTab, setActiveTab] = useState<'ACTIVE' | 'CLOSED'>('ACTIVE');
    const [logoutModalVisible, setLogoutModalVisible] = useState(false);
    const [menuVisible, setMenuVisible] = useState(false);

    // Leads Modal State
    const [leadsModalVisible, setLeadsModalVisible] = useState(false);
    const [selectedComplaintForLeads, setSelectedComplaintForLeads] = useState<any>(null);
    const [activeLeadItemId, setActiveLeadItemId] = useState<string | null>(null);
    const [leadFeedbackSaving, setLeadFeedbackSaving] = useState(false);
    const [leadContactLoading, setLeadContactLoading] = useState<string | null>(null);

    // Modal State
    const [modalVisible, setModalVisible] = useState(false);
    const [modalType, setModalType] = useState<'CLOSE' | 'REOPEN'>('CLOSE');
    const [selectedComplaintId, setSelectedComplaintId] = useState<string | null>(null);
    const [actionLoading, setActionLoading] = useState(false);

    // Notifications
    const [notifications, setNotifications] = useState<Notification[]>([]);
    const [showFeedbackModal, setShowFeedbackModal] = useState(false);
    const [selectedComplaintIdForResolve, setSelectedComplaintIdForResolve] = useState<string | null>(null);

    useFocusEffect(
        useCallback(() => {
            fetchProfile();
        }, [token])
    );

    const fetchProfile = async () => {
        if (!token) {
            setLoading(false);
            return;
        }
        try {
            const response = await fetch(`${API_URL}/auth/me?_t=${Date.now()}`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            setProfile(data);

            // Fetch notifications
            const notifs = await getNotifications(token);
            setNotifications(notifs);
        } catch (error) {
            console.error('Failed to fetch profile', error);
        } finally {
            setLoading(false);
        }
    };

    const handleLogout = () => {
        setLogoutModalVisible(true);
    };

    const confirmLogout = async () => {
        await logout();
        setLogoutModalVisible(false);
    };

    const handleAction = (id: string, type: 'CLOSE' | 'REOPEN') => {
        setSelectedComplaintId(id);
        setModalType(type);
        setModalVisible(true);
    };

    const handleSubmitReason = async (reason: string) => {
        if (!selectedComplaintId) return;

        setActionLoading(true);
        try {
            const newStatus = modalType === 'CLOSE' ? 'CLOSED' : 'OPEN';
            await updateComplaintStatus(selectedComplaintId, newStatus, reason);
            await fetchProfile();
            setModalVisible(false);
            showAlert('Success', `Complaint ${modalType === 'CLOSE' ? 'closed' : 'reopened'} successfully.`);
        } catch (error) {
            showAlert('Error', 'Failed to update complaint status.');
        } finally {
            setActionLoading(false);
        }
    };

    const handleMarkComplaintResolved = (complaintId: string) => {
        setSelectedComplaintIdForResolve(complaintId);
        setShowFeedbackModal(true);
    };

    const handleSubmitFeedback = async (rating: number, comment: string) => {
        setActionLoading(true);
        try {
            if (selectedComplaintIdForResolve) {
                const response = await fetch(`${API_URL}/complaints/${selectedComplaintIdForResolve}/resolve`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({ rating, comment }),
                });
                if (!response.ok) throw new Error('Failed to resolve complaint');
            }
            await fetchProfile();
            setShowFeedbackModal(false);
            showAlert('Success', 'Marked as resolved! Thank you for your feedback.');
        } catch (error) {
            showAlert('Error', 'Failed to mark as resolved.');
        } finally {
            setActionLoading(false);
        }
    };

    const handleVerifyAndClaim = (complaintId: string) => {
        const relatedNotification = notifications.find(n => {
            try {
                const payload = n.payload ? JSON.parse(n.payload) : {};
                return payload.complaintId === complaintId;
            } catch (e) {
                return false;
            }
        });

        if (relatedNotification && relatedNotification.payload) {
            const payload = JSON.parse(relatedNotification.payload);
            router.push({
                pathname: '/victim/verify-notification',
                params: {
                    payload: relatedNotification.payload,
                    notificationId: relatedNotification.id
                }
            });
        } else {
            showAlert('Error', 'Could not find notification details for this verification.');
        }
    };

    const handleOpenLeads = (complaint: any) => {
        const leads = complaint?.leads || [];
        if (leads.length === 0) return;
        if (leads.length === 1 && !leads[0].verified) {
            router.push(`/victim/claim/${leads[0].itemId}`);
            return;
        }
        setSelectedComplaintForLeads(complaint);
        setLeadsModalVisible(true);
    };

    const startLeadContact = async (lead: any, mode: 'chat' | 'call') => {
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
            setLeadsModalVisible(false);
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
            await fetchProfile();
        } catch (err) {
            console.warn('Failed to save lead call feedback:', err);
        } finally {
            setLeadFeedbackSaving(false);
            clearPendingCallFeedback();
            setActiveLeadItemId(null);
        }
    };

    if (!token || !user) {
        return (
            <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={isDesktopWeb ? ['bottom'] : ['top']}>
                {isDesktopWeb ? (
                    <DesktopNavbar activeRoute="profile" />
                ) : (
                    <View style={[styles.header, { backgroundColor: colors.background }]}>
                        <TouchableOpacity
                            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
                            style={[styles.circleIconBtn, { backgroundColor: colors.surface }]}
                        >
                            <ArrowLeft size={20} color={colors.text} />
                        </TouchableOpacity>
                        <Text style={[styles.title, { color: colors.text }]}>Profile</Text>
                        <TouchableOpacity
                            onPress={() => setMenuVisible(true)}
                            style={[styles.circleIconBtn, { backgroundColor: colors.surface }]}
                            accessibilityLabel="Open menu"
                        >
                            <Menu size={19} color={colors.text} />
                        </TouchableOpacity>
                    </View>
                )}
                <AppMenuModal visible={menuVisible} onClose={() => setMenuVisible(false)} />
                <View style={[styles.loadingContainer, { paddingHorizontal: 28, gap: 12 }]}>
                    <Text style={[styles.userName, { color: colors.text, textAlign: 'center' }]}>Log In to Your Profile</Text>
                    <Text style={[styles.userEmail, { color: colors.textSecondary, textAlign: 'center' }]}>
                        Sign in to view your reported items, complaints, messages, calls, and communities.
                    </Text>
                    <TouchableOpacity
                        style={{ backgroundColor: colors.primary, paddingHorizontal: 26, paddingVertical: 13, borderRadius: 9999, marginTop: 8 }}
                        onPress={() => router.replace({ pathname: '/auth/login', params: { redirect: '/account' } } as never)}
                    >
                        <Text style={{ color: '#FFF', fontWeight: '700', fontSize: 15 }}>Log In</Text>
                    </TouchableOpacity>
                </View>
                <FloatingDock activeTab="profile" />
            </SafeAreaView>
        );
    }

    if (loading) {
        return (
            <View style={[styles.loadingContainer, { backgroundColor: colors.background }]}>
                <ActivityIndicator size="large" color={colors.primary} />
            </View>
        );
    }

    const activeComplaints = profile?.complaints?.filter((c: any) => c.status !== 'CLOSED' && c.status !== 'RESOLVED') || [];
    const closedComplaints = profile?.complaints?.filter((c: any) => c.status === 'CLOSED' || c.status === 'RESOLVED') || [];

    const renderComplaintItem = (complaint: any, isClosed: boolean) => {
        const isNotified = complaint.status === 'NOTIFIED';
        const hasVerifiedLead = Array.isArray(complaint.leads) && complaint.leads.some((l: any) => l.verified);

        return (
            <View key={complaint.id} style={[styles.historyItem, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <View style={styles.historyIcon}>
                    {isNotified ? (
                        <Bell size={20} color={colors.primary} />
                    ) : (
                        <FileText size={20} color={isClosed ? colors.success : colors.error} />
                    )}
                </View>
                <View style={styles.historyContent}>
                    <View style={styles.titleRow}>
                        <Text style={[styles.historyTitle, { color: colors.text }]}>{complaint.name}</Text>
                        {isNotified && (
                            <View style={[styles.badge, { backgroundColor: colors.primary + '20' }]}>
                                <Text style={[styles.badgeText, { color: colors.primary }]}>NOTIFIED</Text>
                            </View>
                        )}
                    </View>
                    <Text style={[styles.historyDate, { color: colors.textSecondary }]}>{complaint.date}</Text>
                    {Array.isArray(complaint.leads) && complaint.leads.length > 0 && (
                        <View style={{ marginTop: 8, gap: 4 }}>
                            <TouchableOpacity
                                style={{
                                    alignSelf: 'flex-start',
                                    backgroundColor: colors.primary + '15',
                                    borderColor: colors.primary,
                                    borderWidth: 1,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 10,
                                }}
                                onPress={() => handleOpenLeads(complaint)}
                            >
                                <Text style={{ color: colors.primary, fontSize: 12, fontWeight: '700' }}>
                                    Leads: {complaint.leads.length}
                                </Text>
                            </TouchableOpacity>
                            {complaint.leads[0]?.callFeedback && (
                                <Text style={{ color: '#059669', fontSize: 12, fontWeight: '600' }}>
                                    • {complaint.leads[0].callFeedback}
                                </Text>
                            )}
                        </View>
                    )}
                    {isClosed && complaint.closureReason && (
                        <Text style={[styles.reasonText, { color: colors.textSecondary }]}>Reason: {complaint.closureReason}</Text>
                    )}
                </View>

                {/* Actions for Active (Open/Notified) Complaints */}
                {!isClosed && (
                    <View style={{ gap: 8 }}>
                        {isNotified && !hasVerifiedLead ? (
                            <TouchableOpacity
                                style={[styles.actionButton, { backgroundColor: colors.success + '10' }]}
                                onPress={() => handleVerifyAndClaim(complaint.id)}
                            >
                                <CheckCircle size={16} color={colors.success} />
                                <Text style={[styles.actionText, { color: colors.success }]}>Verify & Claim</Text>
                            </TouchableOpacity>
                        ) : (
                            <TouchableOpacity
                                style={[styles.actionButton, { backgroundColor: colors.primary + '10' }]}
                                onPress={() => router.push({ pathname: '/victim/edit-complaint', params: { id: complaint.id } })}
                            >
                                <Edit2 size={16} color={colors.primary} />
                                <Text style={[styles.actionText, { color: colors.primary }]}>Edit Report</Text>
                            </TouchableOpacity>
                        )}
                        <TouchableOpacity
                            style={[styles.actionButton, { backgroundColor: colors.error + '10' }]}
                            onPress={() => handleAction(complaint.id, 'CLOSE')}
                        >
                            <XCircle size={16} color={colors.error} />
                            <Text style={[styles.actionText, { color: colors.error }]}>Close</Text>
                        </TouchableOpacity>
                    </View>
                )}

                {/* Action for Closed Complaints */}
                {isClosed && (
                    complaint.status === 'RESOLVED' ? (
                        <View style={[styles.badge, { backgroundColor: colors.success + '20' }]}>
                            <Text style={[styles.badgeText, { color: colors.success }]}>✓ RESOLVED</Text>
                        </View>
                    ) : (
                        <View style={{ gap: 8 }}>
                            <TouchableOpacity
                                style={[styles.actionButton, { backgroundColor: colors.success + '10' }]}
                                onPress={() => handleMarkComplaintResolved(complaint.id)}
                            >
                                <CheckCircle size={16} color={colors.success} />
                                <Text style={[styles.actionText, { color: colors.success }]}>Mark Resolved</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={[styles.actionButton, { backgroundColor: colors.primary + '10' }]}
                                onPress={() => handleAction(complaint.id, 'REOPEN')}
                            >
                                <RefreshCw size={16} color={colors.primary} />
                                <Text style={[styles.actionText, { color: colors.primary }]}>Raise Again</Text>
                            </TouchableOpacity>
                        </View>
                    )
                )}
            </View>
        );
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={isDesktopWeb ? ['bottom'] : ['top']}>
            {isDesktopWeb && <DesktopNavbar activeRoute="profile" />}
            <ReasonModal
                visible={modalVisible}
                type={modalType}
                onClose={() => setModalVisible(false)}
                onSubmit={handleSubmitReason}
                loading={actionLoading}
            />
            <FeedbackModal
                visible={showFeedbackModal}
                onClose={() => setShowFeedbackModal(false)}
                onSubmit={handleSubmitFeedback}
                loading={actionLoading}
            />

            <ConfirmModal
                visible={logoutModalVisible}
                title="Logout"
                message="Are you sure you want to logout?"
                onConfirm={confirmLogout}
                onCancel={() => setLogoutModalVisible(false)}
                confirmText="Logout"
                type="danger"
            />

            {!isDesktopWeb && (
                <View style={[styles.header, { backgroundColor: colors.background }]}>
                    <TouchableOpacity
                        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
                        style={[styles.circleIconBtn, { backgroundColor: colors.surface }]}
                    >
                        <ArrowLeft size={20} color={colors.text} />
                    </TouchableOpacity>
                    <Text style={[styles.title, { color: colors.text }]}>Profile</Text>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity
                            onPress={() => router.push('/settings' as never)}
                            style={[styles.circleIconBtn, { backgroundColor: colors.surface }]}
                        >
                            <Settings size={19} color={colors.text} />
                        </TouchableOpacity>
                        <TouchableOpacity
                            onPress={() => setMenuVisible(true)}
                            style={[styles.circleIconBtn, { backgroundColor: colors.surface }]}
                            accessibilityLabel="Open menu"
                        >
                            <Menu size={19} color={colors.text} />
                        </TouchableOpacity>
                        <TouchableOpacity
                            onPress={handleLogout}
                            style={[styles.circleIconBtn, { backgroundColor: colors.surface }]}
                        >
                            <LogOut size={19} color={colors.error} />
                        </TouchableOpacity>
                    </View>
                </View>
            )}
            <AppMenuModal visible={menuVisible} onClose={() => setMenuVisible(false)} />

            <ScrollView
                contentContainerStyle={[
                    styles.content,
                    isDesktopWeb && styles.desktopContent,
                    !isDesktopWeb && { paddingBottom: 112 },
                ]}
                showsVerticalScrollIndicator={false}
            >
                {/* User Identity Card */}
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={styles.avatarContainer}>
                        <View style={[styles.avatar, { backgroundColor: colors.primary }]}>
                            <Text style={styles.avatarText}>
                                {user?.name?.charAt(0).toUpperCase() || 'U'}
                            </Text>
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Text style={[styles.userName, { color: colors.text }]} numberOfLines={1}>
                                    {profile?.name || user?.name}
                                </Text>
                                <ShieldCheck size={18} color={colors.secondary} />
                            </View>
                            {!!(profile?.phone || user?.phone) && (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                                    <Phone size={13} color={colors.textSecondary} />
                                    <Text style={[styles.userEmail, { color: colors.textSecondary }]}>
                                        {profile?.phone || user?.phone}
                                    </Text>
                                </View>
                            )}
                            {!!(profile?.email || user?.email) && (
                                <Text style={[styles.userEmail, { color: colors.textSecondary }]}>
                                    {profile?.email || user?.email}
                                </Text>
                            )}
                            <View style={{ flexDirection: 'row', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                                <View style={[styles.pillTag, { backgroundColor: colors.secondaryContainer }]}>
                                    <Text style={[styles.pillTagText, { color: colors.secondaryText }]}>
                                        {profile?.items?.length || 0} Found Reported
                                    </Text>
                                </View>
                                <View style={[styles.pillTag, { backgroundColor: colors.surfaceVariant }]}>
                                    <Text style={[styles.pillTagText, { color: colors.primary }]}>
                                        Phone Verified
                                    </Text>
                                </View>
                            </View>
                        </View>
                        {isDesktopWeb && (
                            <View style={{ flexDirection: 'row', gap: 8 }}>
                                <TouchableOpacity
                                    onPress={() => router.push('/settings' as never)}
                                    style={[styles.circleIconBtn, { backgroundColor: colors.surfaceContainer }]}
                                >
                                    <Settings size={18} color={colors.text} />
                                </TouchableOpacity>
                                <TouchableOpacity
                                    onPress={handleLogout}
                                    style={[styles.circleIconBtn, { backgroundColor: colors.errorContainer }]}
                                >
                                    <LogOut size={18} color={colors.errorText} />
                                </TouchableOpacity>
                            </View>
                        )}
                    </View>
                </View>

                {/* Stats */}
                <View style={styles.statsContainer}>
                    <View style={[styles.statCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <Package size={22} color={colors.primary} />
                        <Text style={[styles.statValue, { color: colors.text }]}>
                            {profile?.items?.length || 0}
                        </Text>
                        <Text style={[styles.statLabel, { color: colors.textSecondary }]}>Items Reported</Text>
                    </View>
                    <View style={[styles.statCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <FileText size={22} color={colors.secondary} />
                        <Text style={[styles.statValue, { color: colors.text }]}>
                            {profile?.complaints?.length || 0}
                        </Text>
                        <Text style={[styles.statLabel, { color: colors.textSecondary }]}>Complaints Filed</Text>
                    </View>
                </View>

                {profile?.founderStats && profile.founderStats.totalCalls > 0 && (
                    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, paddingVertical: 14 }]}>
                        <Text style={{ color: colors.text, fontWeight: '700', fontSize: 14, marginBottom: 4 }}>
                            Founder Call Tracking ({profile.founderStats.totalCalls} call{profile.founderStats.totalCalls === 1 ? '' : 's'})
                        </Text>
                        <Text style={{ color: colors.textSecondary, fontSize: 13 }}>
                            Owner Confirmed: {profile.founderStats.helpfulCount}  •  Wrong Item: {profile.founderStats.notMatchCount}  •  Flagged: {profile.founderStats.suspiciousCount}
                        </Text>
                    </View>
                )}

                {/* Network & Account Quick Tiles */}
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Network & Tools</Text>
                <View style={styles.networkGrid}>
                    <TouchableOpacity
                        style={[styles.networkCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                        onPress={() => router.push('/account/communities' as never)}
                    >
                        <Users size={22} color={colors.primary} />
                        <Text style={[styles.networkTitle, { color: colors.text }]}>Communities</Text>
                        <Text style={[styles.networkSubtitle, { color: colors.textSecondary }]}>Manage your groups</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.networkCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                        onPress={() => router.push('/account/organizations' as never)}
                    >
                        <Building2 size={22} color={colors.primary} />
                        <Text style={[styles.networkTitle, { color: colors.text }]}>Organizations</Text>
                        <Text style={[styles.networkSubtitle, { color: colors.textSecondary }]}>Manage your orgs</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.networkCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                        onPress={() => router.push('/calls' as never)}
                    >
                        <Phone size={22} color={colors.secondary} />
                        <Text style={[styles.networkTitle, { color: colors.text }]}>Call History</Text>
                        <Text style={[styles.networkSubtitle, { color: colors.textSecondary }]}>Recent voice calls</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.networkCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                        onPress={() => router.push('/notifications' as never)}
                    >
                        <Bell size={22} color={colors.bounty} />
                        <Text style={[styles.networkTitle, { color: colors.text }]}>Notifications</Text>
                        <Text style={[styles.networkSubtitle, { color: colors.textSecondary }]}>Alerts & updates</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.networkCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                        onPress={() => router.push('/manual' as never)}
                    >
                        <BookOpen size={22} color={colors.text} />
                        <Text style={[styles.networkTitle, { color: colors.text }]}>App Manual</Text>
                        <Text style={[styles.networkSubtitle, { color: colors.textSecondary }]}>Guides & how-to</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.networkCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                        onPress={() => router.push('/help' as never)}
                    >
                        <HelpCircle size={22} color={colors.primary} />
                        <Text style={[styles.networkTitle, { color: colors.text }]}>Help & Support</Text>
                        <Text style={[styles.networkSubtitle, { color: colors.textSecondary }]}>Ask FindBot AI</Text>
                    </TouchableOpacity>
                </View>

                {/* Direct Handoff & Switch Account Card */}
                <View style={[styles.handoffRowCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={[styles.handoffIconCircle, { backgroundColor: colors.surfaceVariant }]}>
                        <Handshake size={18} color={colors.primary} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ color: colors.text, fontSize: 14, fontWeight: '700' }} numberOfLines={1}>
                            Safe In-Person Handoffs
                        </Text>
                        <Text style={{ color: colors.textSecondary, fontSize: 12.5 }} numberOfLines={1}>
                            Zero platform fees
                        </Text>
                    </View>
                    <TouchableOpacity
                        style={[styles.switchPill, { backgroundColor: colors.surfaceVariant }]}
                        onPress={handleLogout}
                    >
                        <Text style={{ color: colors.primary, fontSize: 12.5, fontWeight: '700' }}>Switch Account</Text>
                    </TouchableOpacity>
                </View>

                {/* Reported Items (Lost) Section */}
                <Text style={[styles.sectionTitle, { color: colors.text }]}>My Complaints</Text>

                <View style={[styles.tabs, { borderBottomColor: colors.border }]}>
                    <TouchableOpacity
                        style={[styles.tab, activeTab === 'ACTIVE' && { borderBottomColor: colors.primary }]}
                        onPress={() => setActiveTab('ACTIVE')}
                    >
                        <Text style={[
                            styles.tabText,
                            { color: activeTab === 'ACTIVE' ? colors.primary : colors.textSecondary }
                        ]}>Active ({activeComplaints.length})</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                        style={[styles.tab, activeTab === 'CLOSED' && { borderBottomColor: colors.primary }]}
                        onPress={() => setActiveTab('CLOSED')}
                    >
                        <Text style={[
                            styles.tabText,
                            { color: activeTab === 'CLOSED' ? colors.primary : colors.textSecondary }
                        ]}>Closed ({closedComplaints.length})</Text>
                    </TouchableOpacity>
                </View>

                <View style={styles.historyList}>
                    {activeTab === 'ACTIVE' ? (
                        activeComplaints.length > 0 ? (
                            activeComplaints.map((c: any) => renderComplaintItem(c, false))
                        ) : (
                            <View style={[styles.emptyState, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                                    No active complaints.
                                </Text>
                            </View>
                        )
                    ) : (
                        closedComplaints.length > 0 ? (
                            closedComplaints.map((c: any) => renderComplaintItem(c, true))
                        ) : (
                            <View style={[styles.emptyState, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                                    No closed complaints.
                                </Text>
                            </View>
                        )
                    )}
                </View>

                {/* Reported Items (Found) Section */}
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Reported Items</Text>

                {(!profile?.items || profile?.items?.length === 0) ? (
                    <View style={[styles.emptyState, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                            No items reported yet.
                        </Text>
                    </View>
                ) : (
                    <View style={{ gap: 24 }}>
                        {/* Open Reports Sub-section */}
                        {profile?.items?.filter((i: any) => i.status === 'OPEN').length > 0 && (
                            <View style={{ gap: 12 }}>
                                <Text style={[styles.subSectionTitle, { color: colors.textSecondary }]}>My Found Items (Open)</Text>
                                {profile?.items?.filter((i: any) => i.status === 'OPEN').map((item: any) => (
                                    <View key={item.id} style={[styles.historyItem, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                        <View style={styles.historyIcon}>
                                            <Package size={20} color={colors.primary} />
                                        </View>
                                        <View style={styles.historyContent}>
                                            <Text style={[styles.historyTitle, { color: colors.text }]}>{item.name}</Text>
                                            <Text style={[styles.historyDate, { color: colors.textSecondary }]}>{item.date}</Text>
                                        </View>

                                        <TouchableOpacity
                                            style={[styles.actionButton, { backgroundColor: colors.primary + '10' }]}
                                            onPress={() => router.push({ pathname: '/founder/edit-item', params: { id: item.id } })}
                                        >
                                            <Edit2 size={16} color={colors.primary} />
                                            <Text style={[styles.actionText, { color: colors.primary }]}>Edit</Text>
                                        </TouchableOpacity>
                                    </View>
                                ))}
                            </View>
                        )}

                        {/* Notified Matches & Reopened Sub-section */}
                        {profile?.items?.filter((i: any) => i.status === 'NOTIFIED' || i.status === 'REOPENED').length > 0 && (
                            <View style={{ gap: 12 }}>
                                <Text style={[styles.subSectionTitle, { color: colors.textSecondary }]}>Notified Matches</Text>
                                {profile?.items?.filter((i: any) => i.status === 'NOTIFIED' || i.status === 'REOPENED').map((item: any) => (
                                    item.status === 'REOPENED' ? (
                                        <View key={item.id} style={[styles.historyItem, { flexDirection: 'column', alignItems: 'stretch', borderColor: colors.error + '40', backgroundColor: colors.error + '05', borderLeftWidth: 4, borderLeftColor: colors.error }]}>
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                                <View style={[styles.historyIcon, { backgroundColor: colors.error + '10' }]}>
                                                    <AlertCircle size={20} color={colors.error} />
                                                </View>
                                                <View style={{ flex: 1 }}>
                                                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                                        <Text style={[styles.historyTitle, { color: colors.text }]}>{item.name}</Text>
                                                        <View style={[styles.badge, { backgroundColor: colors.error + '20' }]}>
                                                            <Text style={[styles.badgeText, { color: colors.error }]}>REOPENED</Text>
                                                        </View>
                                                    </View>
                                                    <Text style={[styles.historyDate, { color: colors.textSecondary }]}>{item.date}</Text>
                                                </View>
                                            </View>
                                            <View style={{ backgroundColor: colors.surface, padding: 12, borderRadius: 8, marginTop: 12, borderWidth: 1, borderColor: colors.border }}>
                                                <Text style={{ color: colors.error, fontWeight: '700', marginBottom: 4, fontSize: 12 }}>! VICTIM RAISED AGAIN</Text>
                                                <Text style={{ color: colors.textSecondary, fontSize: 13, fontStyle: 'italic' }}>
                                                    "{item.reopenReason || 'No reason provided'}"
                                                </Text>
                                            </View>
                                            <View style={{ flexDirection: 'row', gap: 12, marginTop: 16 }}>
                                                {item.linkedComplaintId && (
                                                    <TouchableOpacity
                                                        style={[styles.actionButton, { flex: 1, justifyContent: 'center', backgroundColor: colors.primary }]}
                                                        onPress={() => router.push({ pathname: '/founder/complaint-detail', params: { id: item.linkedComplaintId, prefillFromItemId: item.id } })}
                                                    >
                                                        <Bell size={16} color="#FFF" />
                                                        <Text style={[styles.actionText, { color: '#FFF' }]}>Update & Notify</Text>
                                                    </TouchableOpacity>
                                                )}
                                            </View>
                                        </View>
                                    ) : (
                                        <View key={item.id} style={[styles.historyItem, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                            <View style={styles.historyIcon}>
                                                <Bell size={20} color={colors.primary} />
                                            </View>
                                            <View style={styles.historyContent}>
                                                <View style={styles.titleRow}>
                                                    <Text style={[styles.historyTitle, { color: colors.text }]}>{item.name}</Text>
                                                    <View style={[styles.badge, { backgroundColor: colors.primary + '20' }]}>
                                                        <Text style={[styles.badgeText, { color: colors.primary }]}>NOTIFIED</Text>
                                                    </View>
                                                </View>
                                                <Text style={[styles.historyDate, { color: colors.textSecondary }]}>{item.date}</Text>
                                                {item.callTrack?.founderFeedback && (
                                                    <Text style={{ color: item.callTrack.founderFeedback === 'ITEM_OWNER_FOUND' ? '#10B981' : '#EF4444', fontSize: 11, fontWeight: '700', marginTop: 2 }}>
                                                        Founder: {item.callTrack.founderFeedback === 'ITEM_OWNER_FOUND' ? 'Item Owner Found' : 'Not an Owner'}
                                                    </Text>
                                                )}
                                                {item.callTrack?.victimReaction && (
                                                    <Text style={{ color: item.callTrack.victimReaction === 'CONFIRMED_HELPFUL' ? '#10B981' : '#F59E0B', fontSize: 11, fontWeight: '700', marginTop: 2 }}>
                                                        Victim: {item.callTrack.victimReaction === 'CONFIRMED_HELPFUL' ? 'Owner Confirmed' : item.callTrack.victimReaction === 'NOT_MY_ITEM' ? 'Wrong Item / Not Mine' : 'Flagged Suspicious'}
                                                    </Text>
                                                )}
                                            </View>
                                            <View style={{ gap: 8 }}>
                                                <TouchableOpacity
                                                    style={[styles.actionButton, { backgroundColor: colors.primary + '10' }]}
                                                    onPress={() => router.push({ pathname: '/founder/edit-item', params: { id: item.id } })}
                                                >
                                                    <Edit2 size={16} color={colors.primary} />
                                                    <Text style={[styles.actionText, { color: colors.primary }]}>Edit Details</Text>
                                                </TouchableOpacity>
                                            </View>
                                        </View>
                                    )
                                ))}
                            </View>
                        )}

                        {/* Closed by Victim Sub-section */}
                        {profile?.items?.filter((i: any) => i.status === 'CLOSED').length > 0 && (
                            <View style={{ gap: 12 }}>
                                <Text style={[styles.subSectionTitle, { color: colors.textSecondary }]}>Closed by Victim</Text>
                                {profile?.items?.filter((i: any) => i.status === 'CLOSED').map((item: any) => (
                                    <View key={item.id} style={[styles.historyItem, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                        <View style={styles.historyIcon}>
                                            <XCircle size={20} color="#F59E0B" />
                                        </View>
                                        <View style={styles.historyContent}>
                                            <View style={styles.titleRow}>
                                                <Text style={[styles.historyTitle, { color: colors.text }]}>{item.name}</Text>
                                                <View style={[styles.badge, { backgroundColor: '#F59E0B' + '20' }]}>
                                                    <Text style={[styles.badgeText, { color: '#F59E0B' }]}>CLOSED</Text>
                                                </View>
                                            </View>
                                            <Text style={[styles.historyDate, { color: colors.textSecondary }]}>{item.date}</Text>
                                            {item.callTrack?.founderFeedback && (
                                                <Text style={{ color: '#EF4444', fontSize: 11, fontWeight: '700', marginTop: 2 }}>
                                                    Founder: {item.callTrack.founderFeedback === 'ITEM_OWNER_FOUND' ? 'Item Owner Found' : 'Not an Owner'}
                                                </Text>
                                            )}
                                            {item.callTrack?.victimReaction && (
                                                <Text style={{ color: '#F59E0B', fontSize: 11, fontWeight: '700', marginTop: 2 }}>
                                                    Victim: {item.callTrack.victimReaction === 'CONFIRMED_HELPFUL' ? 'Owner Confirmed' : item.callTrack.victimReaction === 'NOT_MY_ITEM' ? 'Wrong Item / Not Mine' : 'Flagged Suspicious'}
                                                </Text>
                                            )}
                                        </View>
                                    </View>
                                ))}
                            </View>
                        )}

                        {/* Recovered/Claimed Items Sub-section */}
                        {profile?.items?.filter((i: any) => i.status === 'CLAIMED' || i.status === 'RECOVERED').length > 0 && (
                            <View style={{ gap: 12 }}>
                                <Text style={[styles.subSectionTitle, { color: colors.textSecondary }]}>Resolved Items</Text>
                                {profile?.items?.filter((i: any) => i.status === 'CLAIMED' || i.status === 'RECOVERED').map((item: any) => (
                                    <View key={item.id} style={[styles.historyItem, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                        <View style={styles.historyIcon}>
                                            <CheckCircle size={20} color={colors.success} />
                                        </View>
                                        <View style={styles.historyContent}>
                                            <Text style={[styles.historyTitle, { color: colors.text }]}>{item.name}</Text>
                                            <Text style={[styles.historyDate, { color: colors.textSecondary }]}>{item.date}</Text>
                                            {item.callTrack?.founderFeedback && (
                                                <Text style={{ color: item.callTrack.founderFeedback === 'ITEM_OWNER_FOUND' ? '#10B981' : '#EF4444', fontSize: 11, fontWeight: '700', marginTop: 2 }}>
                                                    Founder: {item.callTrack.founderFeedback === 'ITEM_OWNER_FOUND' ? 'Item Owner Found' : 'Not an Owner'}
                                                </Text>
                                            )}
                                            {item.callTrack?.victimReaction && (
                                                <Text style={{ color: item.callTrack.victimReaction === 'CONFIRMED_HELPFUL' ? '#10B981' : '#F59E0B', fontSize: 11, fontWeight: '700', marginTop: 2 }}>
                                                    Victim: {item.callTrack.victimReaction === 'CONFIRMED_HELPFUL' ? 'Owner Confirmed' : item.callTrack.victimReaction === 'NOT_MY_ITEM' ? 'Wrong Item / Not Mine' : 'Flagged Suspicious'}
                                                </Text>
                                            )}
                                            {item.status === 'RECOVERED' && item.feedbackRating && (
                                                <View style={{ marginTop: 4 }}>
                                                    <View style={{ flexDirection: 'row', gap: 2, alignItems: 'center' }}>
                                                        {[...Array(item.feedbackRating)].map((_, i) => (
                                                            <Star key={i} size={12} color="#F59E0B" fill="#F59E0B" />
                                                        ))}
                                                    </View>
                                                    {item.feedbackComment && (
                                                        <Text style={[styles.reasonText, { color: colors.textSecondary }]}>
                                                            "{item.feedbackComment}"
                                                        </Text>
                                                    )}
                                                </View>
                                            )}
                                        </View>
                                        <View style={{ gap: 8, alignItems: 'flex-end' }}>
                                            <View style={[styles.badge, { backgroundColor: colors.success + '20' }]}>
                                                <Text style={[styles.badgeText, { color: colors.success }]}>✓ {item.status}</Text>
                                            </View>

                                        </View>
                                    </View>
                                ))}
                            </View>
                        )}
                    </View>
                )}
            </ScrollView>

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

            {/* Complaint Leads Modal */}
            <LeadDetailsModal
                visible={leadsModalVisible}
                title={`Leads for ${selectedComplaintForLeads?.name || 'Complaint'}`}
                leads={(selectedComplaintForLeads?.leads || []) as LeadRecord[]}
                contactLoadingKey={leadContactLoading}
                onClose={() => setLeadsModalVisible(false)}
                onContact={startLeadContact}
                onClaim={(lead) => {
                    setLeadsModalVisible(false);
                    router.push(`/victim/claim/${lead.itemId}`);
                }}
            />

            <FloatingDock activeTab="profile" />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    loadingContainer: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 10,
    },
    circleIconBtn: {
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.06,
        shadowRadius: 10,
        elevation: 2,
    },
    backButton: {
        padding: 8,
    },
    title: {
        fontSize: 22,
        fontWeight: '700',
    },
    content: {
        paddingHorizontal: 16,
        paddingTop: 6,
        gap: 16,
    },
    desktopContent: {
        maxWidth: 840,
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: 24,
        paddingTop: 24,
        paddingBottom: 48,
    },
    card: {
        padding: 18,
        borderRadius: 22,
        borderWidth: 1,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.06,
        shadowRadius: 20,
        elevation: 2,
    },
    avatarContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
    },
    avatar: {
        width: 60,
        height: 60,
        borderRadius: 30,
        justifyContent: 'center',
        alignItems: 'center',
    },
    avatarText: {
        color: 'white',
        fontSize: 24,
        fontWeight: 'bold',
    },
    userName: {
        fontSize: 20,
        fontWeight: 'bold',
    },
    userEmail: {
        fontSize: 13.5,
    },
    pillTag: {
        borderRadius: 9999,
        paddingHorizontal: 9,
        paddingVertical: 3,
    },
    pillTagText: {
        fontSize: 11.5,
        fontWeight: '700',
    },
    statsContainer: {
        flexDirection: 'row',
        gap: 12,
    },
    networkGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 12,
    },
    networkCard: {
        width: '48.2%',
        padding: 16,
        borderRadius: 20,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    networkTitle: {
        fontSize: 15,
        fontWeight: 'bold',
        marginTop: 8,
    },
    networkSubtitle: {
        fontSize: 12,
        marginTop: 3,
        textAlign: 'center',
    },
    handoffRowCard: {
        borderRadius: 20,
        borderWidth: 1,
        padding: 14,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    handoffIconCircle: {
        width: 38,
        height: 38,
        borderRadius: 19,
        alignItems: 'center',
        justifyContent: 'center',
    },
    switchPill: {
        borderRadius: 9999,
        paddingHorizontal: 14,
        paddingVertical: 8,
    },
    statCard: {
        flex: 1,
        padding: 16,
        borderRadius: 20,
        borderWidth: 1,
        alignItems: 'center',
        gap: 6,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    statValue: {
        fontSize: 24,
        fontWeight: 'bold',
    },
    statLabel: {
        fontSize: 12,
        fontWeight: '600',
    },
    sectionTitle: {
        fontSize: 18,
        fontWeight: 'bold',
        marginTop: 6,
    },
    subSectionTitle: {
        fontSize: 16,
        fontWeight: '600',
        marginBottom: 4,
        marginTop: 8,
    },
    emptyState: {
        padding: 32,
        borderRadius: 12,
        borderWidth: 1,
        alignItems: 'center',
    },
    emptyText: {
        textAlign: 'center',
    },
    historyList: {
        gap: 12,
    },
    historyItem: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 16,
        borderRadius: 12,
        borderWidth: 1,
        gap: 12,
        justifyContent: 'space-between',
    },
    historyIcon: {
        width: 40,
        height: 40,
        borderRadius: 20,
        backgroundColor: 'rgba(0,0,0,0.05)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    historyContent: {
        flex: 1,
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
    },
    historyTitle: {
        fontSize: 16,
        fontWeight: '600',
    },
    historyDate: {
        fontSize: 12,
    },
    badge: {
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
        alignSelf: 'flex-start',
    },
    badgeText: {
        fontSize: 10,
        fontWeight: 'bold',
    },
    tabs: {
        flexDirection: 'row',
        borderBottomWidth: 1,
        marginBottom: 8,
    },
    tab: {
        flex: 1,
        paddingVertical: 12,
        alignItems: 'center',
        borderBottomWidth: 2,
        borderBottomColor: 'transparent',
    },
    tabText: {
        fontSize: 14,
        fontWeight: '600',
    },
    actionButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 20,
        alignSelf: 'flex-end',
    },
    actionText: {
        fontSize: 12,
        fontWeight: '600',
    },
    reasonText: {
        fontSize: 11,
        fontStyle: 'italic',
        marginTop: 2,
    },
});
