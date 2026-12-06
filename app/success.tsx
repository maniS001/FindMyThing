import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { CheckCircle, MessageCircle, Phone } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Linking, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../components/Button';
import PostCallFeedbackModal from '../components/PostCallFeedbackModal';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useCall } from '../contexts/CallContext';
import { useTheme } from '../contexts/ThemeContext';
import { claimItem, Complaint, getComplaints, getItemById, updateComplaintStatus, updateItemStatus } from '../store';
import { showAlert } from '../utils/alert';

export default function Success() {
    const router = useRouter();
    const { colors } = useTheme();
    const { user, token } = useAuth();
    const { pendingCallFeedback, clearPendingCallFeedback } = useCall();
    const [feedbackSaving, setFeedbackSaving] = useState(false);
    const [savedCallFeedback, setSavedCallFeedback] = useState<string | null>(null);
    const [externalCallFeedbackVisible, setExternalCallFeedbackVisible] = useState(false);
    const awaitingExternalCallRef = useRef(false);
    const params = useLocalSearchParams<{
        type: string;
        message: string;
        contactInfo?: string;
        itemId?: string;
        founderUserId?: string;
        founderName?: string;
    }>();
    const [updating, setUpdating] = useState(false);
    const [contactLoading, setContactLoading] = useState<'chat' | 'call' | null>(null);
    const [resolvedFounderId, setResolvedFounderId] = useState<string>(params.founderUserId || '');
    const [resolvedFounderName, setResolvedFounderName] = useState<string>(params.founderName || 'Founder');
    const [resolvedPhone, setResolvedPhone] = useState<string>(params.contactInfo || '');

    // Complaint Closure State
    const [showComplaintModal, setShowComplaintModal] = useState(false);
    const [userComplaints, setUserComplaints] = useState<Complaint[]>([]);
    const [selectedComplaintId, setSelectedComplaintId] = useState<string | null>(null);

    useEffect(() => {
        if (params.itemId && user) {
            fetchUserComplaints();
        }
        if (params.itemId && !params.founderUserId) {
            getItemById(params.itemId).then((fetched) => {
                if (fetched?.userId) setResolvedFounderId(fetched.userId);
                if ((fetched as any)?.user?.name) setResolvedFounderName((fetched as any).user.name);
                if (fetched?.contactInfo && !params.contactInfo) setResolvedPhone(fetched.contactInfo);
            }).catch(() => {});
        }
    }, [params.itemId, user]);

    useEffect(() => {
        const sub = AppState.addEventListener('change', (nextState) => {
            if (nextState === 'active' && awaitingExternalCallRef.current) {
                awaitingExternalCallRef.current = false;
                if (params.itemId) {
                    setExternalCallFeedbackVisible(true);
                }
            }
        });
        return () => sub.remove();
    }, [params.itemId]);

    useFocusEffect(
        useCallback(() => {
            const onBackPress = () => {
                if (pendingCallFeedback || externalCallFeedbackVisible) {
                    clearPendingCallFeedback();
                    setExternalCallFeedbackVisible(false);
                    return true;
                }
                router.dismissAll();
                router.replace('/');
                return true;
            };
            const backHandler = BackHandler.addEventListener('hardwareBackPress', onBackPress);
            return () => backHandler.remove();
        }, [router, pendingCallFeedback, externalCallFeedbackVisible, clearPendingCallFeedback])
    );

    const handleSelectCallFeedback = async (feedback: string) => {
        if (!params.itemId || !token) {
            clearPendingCallFeedback();
            setExternalCallFeedbackVisible(false);
            return;
        }
        setFeedbackSaving(true);
        try {
            await fetch(`${API_URL}/items/${params.itemId}/lead-feedback`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ feedback }),
            });
            setSavedCallFeedback(feedback);
        } catch (err) {
            console.warn('Failed to save call feedback:', err);
        } finally {
            setFeedbackSaving(false);
            clearPendingCallFeedback();
            setExternalCallFeedbackVisible(false);
        }
    };

    const fetchUserComplaints = async () => {
        try {
            const allComplaints = await getComplaints();
            const myOpenComplaints = allComplaints.filter(c =>
                c.userId === user?.id &&
                (c.status === 'OPEN' || c.status === 'NOTIFIED' || !c.status)
            );
            setUserComplaints(myOpenComplaints);
        } catch (error) {
            console.error('Failed to fetch complaints', error);
        }
    };

    const getTitle = () => {
        switch (params.type) {
            case 'complaint':
                return 'Complaint Filed Successfully!';
            case 'report':
                return 'Item Reported Successfully!';
            case 'payment':
                return 'Payment Successful!';
            case 'verification':
                return 'Identity Verified!';
            case 'notified':
                return 'Victim Notified!';
            default:
                return 'Success!';
        }
    };

    const getMessage = () => {
        if (params.message) return params.message;

        switch (params.type) {
            case 'complaint':
                return 'Your complaint has been registered. We will notify you if someone reports finding a matching item.';
            case 'report':
                return 'Your found item has been posted. Victims can now search and claim it.';
            case 'payment':
                return 'You can now contact the founder to collect your item.';
            case 'verification':
                return 'Contact the founder to collect your item.';
            case 'notified':
                return 'We have securely notified the victim. They will review your report and contact you if it matches.';
            default:
                return 'Your request has been completed successfully.';
        }
    };

    const startFounderContact = async (mode: 'chat' | 'call') => {
        const targetId = resolvedFounderId || params.founderUserId;
        if (!targetId || !token) {
            showAlert('Unavailable', 'Please sign in to contact the founder in-app.');
            return;
        }
        setContactLoading(mode);
        try {
            const res = await fetch(`${API_URL}/conversations`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ recipientId: targetId }),
            });
            const conv = await res.json();
            if (!res.ok || !conv?.id) throw new Error(conv?.error || 'Could not start conversation');
            if (mode === 'call') {
                (router as any).push({
                    pathname: '/call/[conversationId]',
                    params: { conversationId: conv.id, otherName: resolvedFounderName, isInitiator: 'true' },
                });
            } else {
                (router as any).push({
                    pathname: '/chat/[conversationId]',
                    params: { conversationId: conv.id, otherName: resolvedFounderName },
                });
            }
        } catch (e: any) {
            showAlert('Error', e?.message || `Failed to start ${mode}`);
        } finally {
            setContactLoading(null);
        }
    };

    const handleConfirmRecovery = async () => {
        if (!params.itemId) return;

        // If user has active/notified complaints, ask them to close the matching complaint FIRST
        // so the item is not prematurely tagged as CLAIMED while the complaint remains open.
        if (userComplaints.length > 0) {
            setShowComplaintModal(true);
            return;
        }

        setUpdating(true);
        try {
            if (user?.id) {
                await claimItem(params.itemId, user.id);
            } else {
                await updateItemStatus(params.itemId, 'CLAIMED');
            }
            showAlert('Great!', 'We are happy you found your item. The item status has been updated.', [
                { text: 'OK', onPress: () => router.push('/') }
            ]);
        } catch (error) {
            showAlert('Error', 'Failed to update item status. Please try again.');
        } finally {
            setUpdating(false);
        }
    };

    const handleCloseComplaint = async () => {
        if (!selectedComplaintId) {
            router.push('/');
            return;
        }

        setUpdating(true);
        try {
            if (token) {
                await fetch(`${API_URL}/complaints/${selectedComplaintId}/resolve`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ rating: 5, comment: 'Item recovered via FindMyThing' }),
                }).catch(() => {});
            } else {
                await updateComplaintStatus(selectedComplaintId, 'RESOLVED', 'Item recovered via FindMyThing');
            }
            if (params.itemId) {
                if (user?.id) {
                    await claimItem(params.itemId, user.id).catch(() => {});
                } else {
                    await updateItemStatus(params.itemId, 'CLAIMED').catch(() => {});
                }
            }
            setShowComplaintModal(false);
            showAlert('Success', 'Item marked as recovered and complaint closed!', [
                { text: 'OK', onPress: () => router.push('/') }
            ]);
        } catch (error) {
            showAlert('Error', 'Failed to close complaint.');
        } finally {
            setUpdating(false);
        }
    };

    // Determine whether to show the "Go Back" button
    const showBackButton = params.type !== 'complaint' && params.type !== 'notified' && params.type !== 'payment' && params.type !== 'verification';

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
            <PostCallFeedbackModal
                visible={Boolean((pendingCallFeedback || externalCallFeedbackVisible) && params.itemId)}
                otherName={pendingCallFeedback?.otherName || resolvedFounderName}
                loading={feedbackSaving}
                onSelectFeedback={handleSelectCallFeedback}
                onClose={() => {
                    clearPendingCallFeedback();
                    setExternalCallFeedbackVisible(false);
                }}
            />

            {/* Complaint Closure Modal */}
            <Modal visible={showComplaintModal} transparent animationType="slide">
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
                        <Text style={[styles.modalTitle, { color: colors.text }]}>Close Related Complaint?</Text>
                        <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
                            You have open complaints. Does this item resolve one of them?
                        </Text>

                        <ScrollView style={{ maxHeight: 200, marginVertical: 16 }}>
                            {userComplaints.map(complaint => (
                                <TouchableOpacity
                                    key={complaint.id}
                                    style={[
                                        styles.complaintItem,
                                        {
                                            borderColor: selectedComplaintId === complaint.id ? colors.primary : colors.border,
                                            backgroundColor: selectedComplaintId === complaint.id ? colors.primary + '10' : 'transparent'
                                        }
                                    ]}
                                    onPress={() => setSelectedComplaintId(complaint.id)}
                                >
                                    <View style={styles.complaintInfo}>
                                        <Text style={[styles.complaintName, { color: colors.text }]}>{complaint.name}</Text>
                                        <Text style={[styles.complaintDate, { color: colors.textSecondary }]}>{complaint.date}</Text>
                                    </View>
                                    {selectedComplaintId === complaint.id && (
                                        <CheckCircle size={20} color={colors.primary} />
                                    )}
                                </TouchableOpacity>
                            ))}
                        </ScrollView>

                        <View style={styles.modalActions}>
                            <Button
                                title="Skip"
                                variant="outline"
                                onPress={() => { router.dismissAll(); router.replace('/'); }}
                                style={{ flex: 1 }}
                            />
                            <Button
                                title="Close Complaint"
                                onPress={handleCloseComplaint}
                                disabled={!selectedComplaintId}
                                style={{ flex: 1 }}
                            />
                        </View>
                    </View>
                </View>
            </Modal>

            <ScrollView contentContainerStyle={styles.content}>
                <View style={styles.iconContainer}>
                    <CheckCircle size={80} color={colors.success} strokeWidth={2} />
                </View>

                <Text style={[styles.title, { color: colors.text }]}>{getTitle()}</Text>
                <Text style={[styles.message, { color: colors.textSecondary }]}>{getMessage()}</Text>

                {(params.type === 'payment' || params.type === 'verification' || Boolean(resolvedPhone)) && (
                    <View style={[styles.contactCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <Text style={[styles.contactLabel, { color: colors.textSecondary }]}>Contact Founder ({resolvedFounderName}):</Text>
                        {savedCallFeedback && (
                            <View style={{ backgroundColor: '#10B98115', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, marginBottom: 10, borderWidth: 1, borderColor: '#10B981' }}>
                                <Text style={{ color: '#065F46', fontSize: 13, fontWeight: '600', textAlign: 'center' }}>
                                    Feedback saved: {savedCallFeedback}
                                </Text>
                            </View>
                        )}
                        {resolvedPhone ? (
                            <>
                                <Text style={[styles.contactInfo, { color: colors.primary }]}>📞 {resolvedPhone}</Text>
                                <Button
                                    title="Call Phone Number"
                                    onPress={() => {
                                        const phone = resolvedPhone.replace(/[^0-9+]/g, '');
                                        awaitingExternalCallRef.current = true;
                                        Linking.openURL(`tel:${phone}`);
                                    }}
                                    style={{ marginTop: 12 }}
                                />
                            </>
                        ) : (
                            <Text style={{ color: colors.textSecondary, fontSize: 13, textAlign: 'center', marginBottom: 4 }}>
                                No phone number shared. Reach the founder securely via in-app message or call.
                            </Text>
                        )}
                        {(resolvedFounderId || params.founderUserId) ? (
                            <View style={{ flexDirection: 'row', gap: 10, marginTop: 14, width: '100%' }}>
                                <TouchableOpacity
                                    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary, paddingVertical: 12, borderRadius: 12, gap: 6 }}
                                    onPress={() => startFounderContact('chat')}
                                    disabled={contactLoading !== null}
                                >
                                    <MessageCircle size={18} color="#FFF" />
                                    <Text style={{ color: '#FFF', fontWeight: '700', fontSize: 14 }}>
                                        {contactLoading === 'chat' ? 'Opening...' : 'Message'}
                                    </Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#10B981', paddingVertical: 12, borderRadius: 12, gap: 6 }}
                                    onPress={() => startFounderContact('call')}
                                    disabled={contactLoading !== null}
                                >
                                    <Phone size={18} color="#FFF" />
                                    <Text style={{ color: '#FFF', fontWeight: '700', fontSize: 14 }}>
                                        {contactLoading === 'call' ? 'Calling...' : 'In-App Call'}
                                    </Text>
                                </TouchableOpacity>
                            </View>
                        ) : null}
                    </View>
                )}

                {/* Recovery Confirmation Section */}
                {(params.type === 'payment' || params.type === 'verification' || Boolean(resolvedPhone)) && params.itemId && (
                    <View style={[styles.recoverySection, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <Text style={[styles.recoveryTitle, { color: colors.text }]}>Did you recover your item?</Text>
                        <Text style={[styles.recoveryText, { color: colors.textSecondary }]}>
                            If you have successfully collected your item from the founder, please let us know.
                        </Text>
                        <Button
                            title="Yes, I got it!"
                            onPress={handleConfirmRecovery}
                            loading={updating}
                            style={{ marginTop: 12, backgroundColor: '#10B981' }}
                        />
                    </View>
                )}

                <View style={styles.buttonContainer}>
                    <Button
                        title="Go to Home"
                        onPress={() => { router.dismissAll(); router.replace('/'); }}
                        style={{ marginBottom: 12 }}
                        variant="primary"
                    />
                    {showBackButton && (
                        <Button
                            title="Go Back"
                            onPress={() => router.back()}
                            variant="secondary"
                        />
                    )}
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    content: {
        flexGrow: 1,
        justifyContent: 'center',
        alignItems: 'center',
        padding: 24,
    },
    iconContainer: {
        marginBottom: 32,
    },
    title: {
        fontSize: 28,
        fontWeight: '700',
        textAlign: 'center',
        marginBottom: 16,
    },
    message: {
        fontSize: 16,
        textAlign: 'center',
        lineHeight: 24,
        marginBottom: 32,
        maxWidth: 400,
    },
    contactCard: {
        padding: 20,
        borderRadius: 12,
        borderWidth: 1,
        marginBottom: 24,
        width: '100%',
        maxWidth: 400,
    },
    contactLabel: {
        fontSize: 14,
        marginBottom: 8,
    },
    contactInfo: {
        fontSize: 20,
        fontWeight: '600',
    },
    recoverySection: {
        padding: 20,
        borderRadius: 12,
        borderWidth: 1,
        marginBottom: 32,
        width: '100%',
        maxWidth: 400,
        alignItems: 'center',
    },
    recoveryTitle: {
        fontSize: 18,
        fontWeight: '700',
        marginBottom: 8,
    },
    recoveryText: {
        fontSize: 14,
        textAlign: 'center',
        marginBottom: 12,
    },
    buttonContainer: {
        width: '100%',
        maxWidth: 400,
    },
    modalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.5)',
        justifyContent: 'center',
        padding: 24,
    },
    modalContent: {
        borderRadius: 24,
        padding: 24,
    },
    modalTitle: {
        fontSize: 20,
        fontWeight: '700',
        marginBottom: 8,
    },
    modalSubtitle: {
        fontSize: 14,
        marginBottom: 16,
    },
    complaintItem: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: 16,
        borderRadius: 12,
        borderWidth: 1,
        marginBottom: 8,
    },
    complaintInfo: {
        flex: 1,
    },
    complaintName: {
        fontSize: 16,
        fontWeight: '600',
    },
    complaintDate: {
        fontSize: 12,
    },
    modalActions: {
        flexDirection: 'row',
        gap: 12,
        marginTop: 8,
    },
});
