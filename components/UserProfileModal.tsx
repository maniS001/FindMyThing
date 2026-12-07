import React, { useEffect, useState } from 'react';
import {
    ActivityIndicator,
    Modal,
    ScrollView,
    StyleSheet,
    Switch,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import {
    Ban,
    BellOff,
    Calendar,
    CheckCircle2,
    Flag,
    Package,
    PhoneOff,
    ShieldAlert,
    ShieldCheck,
    X,
} from 'lucide-react-native';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { showAlert } from '../utils/alert';
import AppTextInput from './AppTextInput';

const REPORT_REASONS = [
    'Harassment or Misbehavior',
    'Spam or Scam / Money Demand',
    'Fake or Misleading Claims',
    'Inappropriate Content',
    'Other',
];

export interface UserSafetyStatusUpdate {
    userId: string;
    isBlockedByMe: boolean;
    hasBlockedMe: boolean;
    muteChat: boolean;
    muteCalls: boolean;
}

interface UserProfileModalProps {
    visible: boolean;
    userId: string | null;
    fallbackName?: string;
    conversationId?: string;
    contextType?: 'CHAT' | 'CALL' | 'PROFILE';
    onClose: () => void;
    onStatusChange?: (status: UserSafetyStatusUpdate) => void;
}

interface ProfileData {
    id: string;
    displayName: string;
    publicId?: string | null;
    showNameToOthers?: boolean;
    memberSince: string;
    stats: {
        itemsReported: number;
        itemsRecovered: number;
        complaintsFiled: number;
    };
    isBlockedByMe: boolean;
    hasBlockedMe: boolean;
    muteChat: boolean;
    muteCalls: boolean;
    alreadyReportedByMe: boolean;
}

export default function UserProfileModal({
    visible,
    userId,
    fallbackName = 'User',
    conversationId,
    contextType = 'CHAT',
    onClose,
    onStatusChange,
}: UserProfileModalProps) {
    const { theme, colors } = useTheme();
    const { token } = useAuth();

    const [loading, setLoading] = useState(false);
    const [profile, setProfile] = useState<ProfileData | null>(null);
    const [updatingMute, setUpdatingMute] = useState<'chat' | 'calls' | null>(null);
    const [blockingAction, setBlockingAction] = useState(false);
    const [confirmBlockVisible, setConfirmBlockVisible] = useState(false);

    // Report UI state
    const [showReportForm, setShowReportForm] = useState(false);
    const [selectedReason, setSelectedReason] = useState('');
    const [reportDetails, setReportDetails] = useState('');
    const [submittingReport, setSubmittingReport] = useState(false);

    useEffect(() => {
        if (!visible || !userId || !token) return;
        let cancelled = false;
        setLoading(true);
        setShowReportForm(false);
        setConfirmBlockVisible(false);
        setSelectedReason('');
        setReportDetails('');

        fetch(`${API_URL}/users/${userId}/profile`, {
            headers: { Authorization: `Bearer ${token}` },
        })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
                if (!cancelled && data?.id) {
                    setProfile(data);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [visible, userId, token]);

    const emitChange = (next: ProfileData) => {
        onStatusChange?.({
            userId: next.id,
            isBlockedByMe: next.isBlockedByMe,
            hasBlockedMe: next.hasBlockedMe,
            muteChat: next.muteChat,
            muteCalls: next.muteCalls,
        });
    };

    const handleToggleMute = async (field: 'muteChat' | 'muteCalls', nextVal: boolean) => {
        if (!token || !userId || !profile) return;
        setUpdatingMute(field === 'muteChat' ? 'chat' : 'calls');
        try {
            const res = await fetch(`${API_URL}/users/${userId}/mute`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ [field]: nextVal }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not update mute setting');

            const updated: ProfileData = {
                ...profile,
                muteChat: Boolean(data.muteChat),
                muteCalls: Boolean(data.muteCalls),
            };
            setProfile(updated);
            emitChange(updated);
        } catch (err: any) {
            showAlert('Error', err?.message || 'Could not update notification settings.');
        } finally {
            setUpdatingMute(null);
        }
    };

    const handleToggleBlock = async () => {
        if (!token || !userId || !profile) return;
        const shouldUnblock = profile.isBlockedByMe;
        setBlockingAction(true);
        try {
            const res = await fetch(`${API_URL}/users/${userId}/block`, {
                method: shouldUnblock ? 'DELETE' : 'POST',
                headers: { Authorization: `Bearer ${token}` },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not update block status');

            const updated: ProfileData = {
                ...profile,
                isBlockedByMe: !shouldUnblock,
            };
            setProfile(updated);
            setConfirmBlockVisible(false);
            emitChange(updated);
            showAlert(
                shouldUnblock ? 'User Unblocked' : 'User Blocked',
                shouldUnblock
                    ? `${updated.displayName} can now send you messages and calls again.`
                    : `${updated.displayName} has been blocked and can no longer message or call you.`
            );
        } catch (err: any) {
            showAlert('Error', err?.message || 'Action failed.');
        } finally {
            setBlockingAction(false);
        }
    };

    const handleSubmitReport = async () => {
        if (!token || !userId || !selectedReason) {
            showAlert('Select a Reason', 'Please choose a reason for reporting this user.');
            return;
        }
        setSubmittingReport(true);
        try {
            const res = await fetch(`${API_URL}/users/${userId}/report`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    reason: selectedReason,
                    details: reportDetails.trim() || undefined,
                    contextType,
                    conversationId,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Failed to submit report');

            setProfile((prev) => (prev ? { ...prev, alreadyReportedByMe: true } : prev));
            setShowReportForm(false);
            setSelectedReason('');
            setReportDetails('');
            showAlert(
                'Report Submitted',
                'Thank you. We have recorded your report for safety review.'
            );
        } catch (err: any) {
            showAlert('Error', err?.message || 'Failed to submit report.');
        } finally {
            setSubmittingReport(false);
        }
    };

    const shownName = profile?.displayName || fallbackName || 'User';
    const memberYear = profile?.memberSince
        ? new Date(profile.memberSince).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
        : '';

    return (
        <Modal
            visible={visible}
            transparent
            animationType="slide"
            onRequestClose={onClose}
        >
            <View style={styles.overlay}>
                <View style={[styles.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    {/* Header */}
                    <View style={[styles.sheetHeader, { borderBottomColor: colors.border }]}>
                        <Text style={[styles.sheetTitle, { color: colors.text }]}>User Profile</Text>
                        <TouchableOpacity onPress={onClose} style={styles.closeBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                            <X size={20} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>

                    {loading && !profile ? (
                        <View style={styles.loadingBox}>
                            <ActivityIndicator size="large" color={colors.primary} />
                        </View>
                    ) : (
                        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollBody} keyboardShouldPersistTaps="handled">
                            {/* Avatar & Identity */}
                            <View style={styles.identitySection}>
                                <View style={[styles.avatarCircle, { backgroundColor: profile?.isBlockedByMe ? '#64748B' : colors.primary }]}>
                                    <Text style={styles.avatarInitial}>{shownName[0]?.toUpperCase() || '?'}</Text>
                                </View>
                                <Text style={[styles.userName, { color: colors.text }]}>{shownName}</Text>
                                {!!profile?.publicId && (
                                    <View style={[styles.idPill, { backgroundColor: colors.background, borderColor: colors.border }]}>
                                        <Text style={[styles.idText, { color: colors.textSecondary }]}>ID: {profile.publicId}</Text>
                                    </View>
                                )}
                                {!!memberYear && (
                                    <View style={styles.memberRow}>
                                        <Calendar size={13} color={colors.textSecondary} />
                                        <Text style={[styles.memberText, { color: colors.textSecondary }]}>Member since {memberYear}</Text>
                                    </View>
                                )}
                            </View>

                            {/* Stats */}
                            {profile?.stats && (
                                <View style={[styles.statsRow, { backgroundColor: colors.background, borderColor: colors.border }]}>
                                    <View style={styles.statCol}>
                                        <Package size={16} color={colors.primary} />
                                        <Text style={[styles.statVal, { color: colors.text }]}>{profile.stats.itemsReported}</Text>
                                        <Text style={[styles.statLbl, { color: colors.textSecondary }]}>Found Posts</Text>
                                    </View>
                                    <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
                                    <View style={styles.statCol}>
                                        <ShieldCheck size={16} color="#10B981" />
                                        <Text style={[styles.statVal, { color: colors.text }]}>{profile.stats.itemsRecovered}</Text>
                                        <Text style={[styles.statLbl, { color: colors.textSecondary }]}>Returned</Text>
                                    </View>
                                    <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
                                    <View style={styles.statCol}>
                                        <CheckCircle2 size={16} color="#F59E0B" />
                                        <Text style={[styles.statVal, { color: colors.text }]}>{profile.stats.complaintsFiled}</Text>
                                        <Text style={[styles.statLbl, { color: colors.textSecondary }]}>Complaints</Text>
                                    </View>
                                </View>
                            )}

                            {/* Mute Notifications Controls */}
                            <View style={[styles.sectionCard, { backgroundColor: colors.background, borderColor: colors.border }]}>
                                <Text style={[styles.sectionTitle, { color: colors.text }]}>Notifications</Text>

                                <View style={styles.toggleRow}>
                                    <View style={styles.toggleLeft}>
                                        <BellOff size={18} color={profile?.muteChat ? '#F59E0B' : colors.textSecondary} />
                                        <View style={{ flex: 1 }}>
                                            <Text style={[styles.toggleTitle, { color: colors.text }]}>Mute Chat Notifications</Text>
                                            <Text style={[styles.toggleSub, { color: colors.textSecondary }]}>
                                                Silence push alerts; see messages only when you open Chats
                                            </Text>
                                        </View>
                                    </View>
                                    <Switch
                                        value={Boolean(profile?.muteChat)}
                                        onValueChange={(val) => handleToggleMute('muteChat', val)}
                                        disabled={updatingMute === 'chat' || !profile}
                                        trackColor={{ false: colors.border, true: colors.primary + '80' }}
                                        thumbColor={profile?.muteChat ? colors.primary : '#F4F3F4'}
                                    />
                                </View>

                                <View style={[styles.rowDivider, { backgroundColor: colors.border }]} />

                                <View style={styles.toggleRow}>
                                    <View style={styles.toggleLeft}>
                                        <PhoneOff size={18} color={profile?.muteCalls ? '#F59E0B' : colors.textSecondary} />
                                        <View style={{ flex: 1 }}>
                                            <Text style={[styles.toggleTitle, { color: colors.text }]}>Mute Call Notifications</Text>
                                            <Text style={[styles.toggleSub, { color: colors.textSecondary }]}>
                                                Silence incoming call rings and outside alerts from this user
                                            </Text>
                                        </View>
                                    </View>
                                    <Switch
                                        value={Boolean(profile?.muteCalls)}
                                        onValueChange={(val) => handleToggleMute('muteCalls', val)}
                                        disabled={updatingMute === 'calls' || !profile}
                                        trackColor={{ false: colors.border, true: colors.primary + '80' }}
                                        thumbColor={profile?.muteCalls ? colors.primary : '#F4F3F4'}
                                    />
                                </View>
                            </View>

                            {/* Report / Block Safety Controls */}
                            <View style={[styles.sectionCard, { backgroundColor: colors.background, borderColor: colors.border }]}>
                                <Text style={[styles.sectionTitle, { color: colors.text }]}>Safety & Moderation</Text>

                                {/* Block / Unblock confirmation or trigger */}
                                {confirmBlockVisible ? (
                                    <View style={[styles.confirmBox, { borderColor: '#EF4444', backgroundColor: '#EF444412' }]}>
                                        <Text style={[styles.confirmTitle, { color: colors.text }]}>
                                            {profile?.isBlockedByMe ? `Unblock ${shownName}?` : `Block ${shownName}?`}
                                        </Text>
                                        <Text style={[styles.confirmDesc, { color: colors.textSecondary }]}>
                                            {profile?.isBlockedByMe
                                                ? 'They will be able to send messages and call you again.'
                                                : 'Blocked users cannot send you chat messages or call you.'}
                                        </Text>
                                        <View style={styles.confirmBtnRow}>
                                            <TouchableOpacity
                                                style={[styles.smallBtn, { borderColor: colors.border, borderWidth: 1 }]}
                                                onPress={() => setConfirmBlockVisible(false)}
                                                disabled={blockingAction}
                                            >
                                                <Text style={{ color: colors.text, fontWeight: '600' }}>Cancel</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity
                                                style={[styles.smallBtn, { backgroundColor: profile?.isBlockedByMe ? colors.primary : '#EF4444' }]}
                                                onPress={handleToggleBlock}
                                                disabled={blockingAction}
                                            >
                                                {blockingAction ? (
                                                    <ActivityIndicator size="small" color="#FFF" />
                                                ) : (
                                                    <Text style={{ color: '#FFF', fontWeight: '700' }}>
                                                        {profile?.isBlockedByMe ? 'Unblock' : 'Block'}
                                                    </Text>
                                                )}
                                            </TouchableOpacity>
                                        </View>
                                    </View>
                                ) : (
                                    <TouchableOpacity
                                        style={[
                                            styles.actionBtn,
                                            {
                                                borderColor: profile?.isBlockedByMe ? colors.primary : '#EF444460',
                                                backgroundColor: profile?.isBlockedByMe ? colors.primary + '14' : '#EF444412',
                                            },
                                        ]}
                                        onPress={() => setConfirmBlockVisible(true)}
                                    >
                                        <Ban size={18} color={profile?.isBlockedByMe ? colors.primary : '#EF4444'} />
                                        <Text style={[styles.actionBtnText, { color: profile?.isBlockedByMe ? colors.primary : '#EF4444' }]}>
                                            {profile?.isBlockedByMe ? 'Unblock User' : 'Block User'}
                                        </Text>
                                    </TouchableOpacity>
                                )}

                                {/* Report User trigger or inline form */}
                                {!showReportForm ? (
                                    <TouchableOpacity
                                        style={[
                                            styles.actionBtn,
                                            {
                                                borderColor: theme === 'light' ? colors.inputBorder : colors.border,
                                                backgroundColor: colors.surface,
                                            },
                                        ]}
                                        onPress={() => setShowReportForm(true)}
                                    >
                                        <Flag size={18} color="#F59E0B" />
                                        <Text style={[styles.actionBtnText, { color: colors.text }]}>
                                            {profile?.alreadyReportedByMe ? 'Report User Again' : 'Report User'}
                                        </Text>
                                    </TouchableOpacity>
                                ) : (
                                    <View style={[styles.reportCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                        <View style={styles.reportHeader}>
                                            <ShieldAlert size={18} color="#F59E0B" />
                                            <Text style={[styles.reportHeading, { color: colors.text }]}>Select a Reason</Text>
                                        </View>
                                        {REPORT_REASONS.map((reason) => {
                                            const active = selectedReason === reason;
                                            return (
                                                <TouchableOpacity
                                                    key={reason}
                                                    style={[
                                                        styles.reasonRow,
                                                        {
                                                            borderColor: active ? colors.primary : colors.border,
                                                            backgroundColor: active ? colors.primary + '14' : colors.background,
                                                        },
                                                    ]}
                                                    onPress={() => setSelectedReason(reason)}
                                                >
                                                    <View
                                                        style={[
                                                            styles.radioOuter,
                                                            { borderColor: active ? colors.primary : colors.textSecondary },
                                                        ]}
                                                    >
                                                        {active && <View style={[styles.radioInner, { backgroundColor: colors.primary }]} />}
                                                    </View>
                                                    <Text style={[styles.reasonText, { color: colors.text }]}>{reason}</Text>
                                                </TouchableOpacity>
                                            );
                                        })}

                                        <AppTextInput
                                            bordered
                                            style={[styles.detailsInput, { backgroundColor: colors.background, color: colors.text }]}
                                            placeholder="Optional details about what happened..."
                                            value={reportDetails}
                                            onChangeText={setReportDetails}
                                            multiline
                                            numberOfLines={3}
                                            maxLength={500}
                                        />

                                        <View style={styles.confirmBtnRow}>
                                            <TouchableOpacity
                                                style={[styles.smallBtn, { borderColor: colors.border, borderWidth: 1 }]}
                                                onPress={() => setShowReportForm(false)}
                                                disabled={submittingReport}
                                            >
                                                <Text style={{ color: colors.text, fontWeight: '600' }}>Cancel</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity
                                                style={[
                                                    styles.smallBtn,
                                                    { backgroundColor: selectedReason ? '#F59E0B' : colors.border },
                                                ]}
                                                onPress={handleSubmitReport}
                                                disabled={submittingReport || !selectedReason}
                                            >
                                                {submittingReport ? (
                                                    <ActivityIndicator size="small" color="#FFF" />
                                                ) : (
                                                    <Text style={{ color: '#FFF', fontWeight: '700' }}>Submit Report</Text>
                                                )}
                                            </TouchableOpacity>
                                        </View>
                                    </View>
                                )}
                            </View>
                        </ScrollView>
                    )}
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(15, 23, 42, 0.65)',
        justifyContent: 'flex-end',
        alignItems: 'center',
    },
    sheet: {
        width: '100%',
        maxWidth: 520,
        maxHeight: '88%',
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        borderWidth: 1,
        overflow: 'hidden',
    },
    sheetHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 20,
        paddingVertical: 14,
        borderBottomWidth: 1,
    },
    sheetTitle: {
        fontSize: 17,
        fontWeight: '700',
    },
    closeBtn: {
        padding: 4,
    },
    loadingBox: {
        paddingVertical: 60,
        alignItems: 'center',
        justifyContent: 'center',
    },
    scrollBody: {
        padding: 20,
        gap: 16,
        paddingBottom: 32,
    },
    identitySection: {
        alignItems: 'center',
        gap: 6,
    },
    avatarCircle: {
        width: 72,
        height: 72,
        borderRadius: 36,
        justifyContent: 'center',
        alignItems: 'center',
        marginBottom: 4,
    },
    avatarInitial: {
        color: '#FFF',
        fontSize: 28,
        fontWeight: '800',
    },
    userName: {
        fontSize: 20,
        fontWeight: '800',
        textAlign: 'center',
    },
    idPill: {
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
    },
    idText: {
        fontSize: 12,
        fontWeight: '600',
    },
    memberRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        marginTop: 2,
    },
    memberText: {
        fontSize: 12,
    },
    statsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        borderRadius: 14,
        borderWidth: 1,
        paddingVertical: 12,
        paddingHorizontal: 8,
    },
    statCol: {
        flex: 1,
        alignItems: 'center',
        gap: 3,
    },
    statVal: {
        fontSize: 17,
        fontWeight: '800',
    },
    statLbl: {
        fontSize: 11,
        fontWeight: '500',
    },
    statDivider: {
        width: 1,
        height: 36,
    },
    sectionCard: {
        borderRadius: 14,
        borderWidth: 1,
        padding: 14,
        gap: 12,
    },
    sectionTitle: {
        fontSize: 14,
        fontWeight: '700',
    },
    toggleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
    },
    toggleLeft: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
    },
    toggleTitle: {
        fontSize: 14,
        fontWeight: '600',
    },
    toggleSub: {
        fontSize: 12,
        lineHeight: 16,
        marginTop: 2,
    },
    rowDivider: {
        height: 1,
    },
    actionBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: 12,
        borderWidth: 1,
    },
    actionBtnText: {
        fontSize: 15,
        fontWeight: '700',
    },
    confirmBox: {
        borderWidth: 1,
        borderRadius: 12,
        padding: 14,
        gap: 8,
    },
    confirmTitle: {
        fontSize: 15,
        fontWeight: '700',
    },
    confirmDesc: {
        fontSize: 13,
        lineHeight: 18,
    },
    confirmBtnRow: {
        flexDirection: 'row',
        gap: 10,
        marginTop: 4,
    },
    smallBtn: {
        flex: 1,
        paddingVertical: 10,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
    },
    reportCard: {
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        gap: 8,
    },
    reportHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginBottom: 2,
    },
    reportHeading: {
        fontSize: 14,
        fontWeight: '700',
    },
    reasonRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
    },
    radioOuter: {
        width: 18,
        height: 18,
        borderRadius: 9,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    radioInner: {
        width: 9,
        height: 9,
        borderRadius: 5,
    },
    reasonText: {
        fontSize: 13,
        fontWeight: '600',
        flex: 1,
    },
    detailsInput: {
        minHeight: 74,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        fontSize: 14,
        textAlignVertical: 'top',
        marginTop: 4,
    },
});
