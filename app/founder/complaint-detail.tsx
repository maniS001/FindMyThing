import { useLocalSearchParams, useRouter } from 'expo-router';
import {
    ArrowLeft,
    Award,
    Calendar,
    ExternalLink,
    Lock,
    MapPin,
    MessageCircle,
    Phone,
    PhoneCall,
    Send,
    Share2,
    ShieldCheck,
} from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
    Image,
    Linking,
    Platform,
    ScrollView,
    Share,
    StyleSheet,
    Text,
    TouchableOpacity,
    useWindowDimensions,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppTextInput from '../../components/AppTextInput';
import Button from '../../components/Button';
import DesktopNavbar from '../../components/DesktopNavbar';
import FloatingDock from '../../components/FloatingDock';
import NotifyOwnerModal from '../../components/NotifyOwnerModal';
import ZoomableImageModal from '../../components/ZoomableImageModal';
import { API_URL } from '../../constants/api';
import { CONFIG } from '../../constants/config';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { Complaint, getComplaintById, Item, notifyOwner, updateComplaintStatus } from '../../store';
import { showAlert } from '../../utils/alert';
import { buildGoogleMapsUrl } from '../../utils/chatMessagePayload';

export default function ComplaintDetail() {
    const { id, prefillFromItemId } = useLocalSearchParams<{ id: string; prefillFromItemId?: string }>();
    const { colors } = useTheme();
    const { token, user } = useAuth();
    const { width } = useWindowDimensions();
    const isDesktopWeb = Platform.OS === 'web' && width >= 960;
    const IMAGE_WIDTH = Math.min(width - 48, 760);
    const router = useRouter();
    const [complaint, setComplaint] = useState<Complaint | null>(null);
    const [loading, setLoading] = useState(true);
    const [notifyModalVisible, setNotifyModalVisible] = useState(false);
    const [notifyLoading, setNotifyLoading] = useState(false);
    const [userItems, setUserItems] = useState<Item[]>([]);
    const [zoomImageUri, setZoomImageUri] = useState<string | null>(null);
    const [tipText, setTipText] = useState('');
    const [tipSending, setTipSending] = useState(false);
    const [tipSent, setTipSent] = useState(false);

    useEffect(() => {
        const fetchData = async () => {
            if (id) {
                const fetchedComplaint = await getComplaintById(id);
                setComplaint(fetchedComplaint);
            }

            if (token) {
                try {
                    const response = await fetch(`${API_URL}/auth/me`, {
                        headers: { Authorization: `Bearer ${token}` }
                    });
                    if (response.ok) {
                        const data = await response.json();
                        setUserItems(data.items || []);
                    }
                } catch (error) {
                    console.error('Failed to fetch user items', error);
                }
            }
            setLoading(false);
        };
        fetchData();
    }, [id, token]);

    useEffect(() => {
        if (prefillFromItemId && !loading && userItems.length > 0) {
            setNotifyModalVisible(true);
        }
    }, [prefillFromItemId, loading, userItems]);

    const handleNotify = async (data: { questions: { question: string; answer: string }[]; description: string; phone: string; itemId?: string }) => {
        if (!complaint || !token) return;
        setNotifyLoading(true);
        try {
            await notifyOwner(complaint.id, {
                ...data,
                itemId: data.itemId || ''
            }, token);

            // Update complaint status to NOTIFIED locally and on backend
            await updateComplaintStatus(complaint.id, 'NOTIFIED');

            setNotifyModalVisible(false);
            // Navigate to success screen
            (router as any).push({
                pathname: '/success',
                params: { type: 'notified' }
            });
        } catch (error) {
            showAlert('Error', 'Failed to notify owner.');
        } finally {
            setNotifyLoading(false);
        }
    };


    const handleMessage = async () => {
        if (!complaint || !complaint.userId || !token) return;
        try {
            const res = await fetch(`${API_URL}/conversations`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ recipientId: complaint.userId, complaintId: complaint.id })
            });
            const conv = await res.json();
            (router as any).push({ pathname: '/chat/[conversationId]', params: { conversationId: conv.id, otherName: (complaint as any).user?.name || 'User' } });
        } catch { showAlert('Error', 'Failed to open chat'); }
    };

    const handleDirectCall = () => {
        if (!complaint?.contactInfo) return;
        const cleanNumber = complaint.contactInfo.replace(/[^0-9+]/g, '');
        if (cleanNumber) {
            Linking.openURL(`tel:${cleanNumber}`).catch(() => {
                showAlert('Call Failed', `Unable to launch dialer. Number: ${complaint.contactInfo}`);
            });
        }
    };

    const handleOpenMap = () => {
        if (!complaint) return;
        const hasCoords = typeof complaint.latitude === 'number' && typeof complaint.longitude === 'number';
        const url = hasCoords
            ? buildGoogleMapsUrl(complaint.latitude!, complaint.longitude!)
            : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(complaint.location || '')}`;
        Linking.openURL(url).catch(() => {
            showAlert('Map Unavailable', 'Could not open map application for this location.');
        });
    };

    const handleCall = async () => {
        if (!complaint || !complaint.userId || !token) return;
        try {
            const res = await fetch(`${API_URL}/conversations`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ recipientId: complaint.userId, complaintId: complaint.id })
            });
            const conv = await res.json();
            (router as any).push({
                pathname: '/call/[conversationId]',
                params: {
                    conversationId: conv.id,
                    otherName: (complaint as any).user?.name || 'User',
                    isInitiator: 'true',
                    complaintId: complaint.id,
                    complaintName: complaint.name,
                    callRole: 'FOUNDER_TO_VICTIM',
                },
            });
        } catch { showAlert('Error', 'Failed to start call'); }
    };

    if (loading) {
        return (
            <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
                <View style={styles.center}>
                    <Text style={{ color: colors.text }}>Loading...</Text>
                </View>
            </SafeAreaView>
        );
    }

    if (!complaint) {
        return (
            <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
                <View style={styles.center}>
                    <Text style={{ color: colors.text }}>Complaint not found</Text>
                </View>
            </SafeAreaView>
        );
    }

    let images: string[] = [];
    if (complaint.imageUris && Array.isArray(complaint.imageUris)) {
        images = complaint.imageUris;
    } else if (typeof complaint.imageUris === 'string') {
        try {
            const parsed = JSON.parse(complaint.imageUris);
            if (Array.isArray(parsed)) images = parsed;
            else images = [complaint.imageUris];
        } catch (e) {
            images = [complaint.imageUris];
        }
    }

    const handleShare = async () => {
        if (!complaint) return;
        try {
            await Share.share({
                message: `Lost item alert on FindMyThing: ${complaint.name} near ${complaint.location}.${complaint.cashPrize ? ` Reward: ${complaint.cashPrize}` : ''}`,
            });
        } catch {}
    };

    const handleSendQuickTip = async () => {
        if (!complaint || !complaint.userId) return;
        if (!token || !user) {
            router.push({
                pathname: '/auth/login',
                params: {
                    redirect: `/founder/complaint-detail?id=${complaint.id}`,
                    hint: 'Sign in to send a verified tip or message the owner.',
                },
            } as never);
            return;
        }
        setTipSending(true);
        try {
            const res = await fetch(`${API_URL}/conversations`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ recipientId: complaint.userId, complaintId: complaint.id }),
            });
            const conv = await res.json();
            if (!res.ok || !conv?.id) throw new Error('Failed to start conversation');

            if (tipText.trim()) {
                await fetch(`${API_URL}/conversations/${conv.id}/messages`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ content: tipText.trim() }),
                });
                setTipSent(true);
                setTipText('');
            }
            (router as any).push({
                pathname: '/chat/[conversationId]',
                params: { conversationId: conv.id, otherName: (complaint as any).user?.name || 'User' },
            });
        } catch {
            showAlert('Error', 'Failed to send tip. Please try again.');
        } finally {
            setTipSending(false);
        }
    };

    const isResolved = complaint.status === 'RESOLVED' || complaint.status === 'CLOSED';
    const caseCode = `CASE #${String(complaint.id || '').slice(-6).toUpperCase()}`;
    const posterName = (complaint as any).user?.name || 'Verified Owner';

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={isDesktopWeb ? ['bottom'] : ['top']}>
            {isDesktopWeb ? (
                <DesktopNavbar activeRoute="home" />
            ) : (
                <View style={[styles.topHeader, { backgroundColor: colors.background }]}>
                    <TouchableOpacity
                        style={[styles.circleBtn, { backgroundColor: colors.surface }]}
                        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
                    >
                        <ArrowLeft size={20} color={colors.text} />
                    </TouchableOpacity>
                    <Text style={[styles.caseCodeText, { color: colors.textSecondary }]}>{caseCode}</Text>
                    <TouchableOpacity style={[styles.circleBtn, { backgroundColor: colors.surface }]} onPress={handleShare}>
                        <Share2 size={19} color={colors.text} />
                    </TouchableOpacity>
                </View>
            )}

            <ScrollView
                contentContainerStyle={[
                    styles.content,
                    isDesktopWeb && styles.desktopContent,
                    !isDesktopWeb && { paddingBottom: 112 },
                ]}
                showsVerticalScrollIndicator={false}
            >
                {/* Hero Photo & Title Card */}
                <View style={[styles.heroCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    {images.length > 0 && (
                        <View style={styles.imageContainer}>
                            <ScrollView
                                horizontal
                                showsHorizontalScrollIndicator={false}
                                contentContainerStyle={styles.imageScrollContent}
                                snapToInterval={IMAGE_WIDTH}
                                decelerationRate="fast"
                                pagingEnabled={false}
                            >
                                {images.map((uri: string, index: number) => (
                                    <TouchableOpacity
                                        key={index}
                                        activeOpacity={0.9}
                                        onPress={() => setZoomImageUri(uri)}
                                    >
                                        <Image
                                            source={{ uri }}
                                            style={[styles.scrollImage, { width: IMAGE_WIDTH, backgroundColor: colors.surfaceLow }]}
                                            resizeMode="cover"
                                        />
                                    </TouchableOpacity>
                                ))}
                            </ScrollView>
                            {images.length > 1 && (
                                <View style={styles.pagination}>
                                    <Text style={styles.paginationText}>
                                        {images.length} photos · Tap to zoom
                                    </Text>
                                </View>
                            )}
                        </View>
                    )}

                    <View style={styles.heroBody}>
                        <View style={styles.heroMetaRow}>
                            {complaint.cashPrize ? (
                                <View style={[styles.badgePill, { backgroundColor: colors.bountyContainer }]}>
                                    <Award size={14} color={colors.bountyText} />
                                    <Text style={[styles.badgeText, { color: colors.bountyText }]}>
                                        {complaint.cashPrize} Reward
                                    </Text>
                                </View>
                            ) : (
                                <View style={[styles.badgePill, { backgroundColor: isResolved ? colors.secondaryContainer : colors.errorContainer }]}>
                                    <Text style={[styles.badgeText, { color: isResolved ? colors.secondaryText : colors.errorText }]}>
                                        {isResolved ? 'Resolved' : 'Lost Alert'}
                                    </Text>
                                </View>
                            )}
                            {!!complaint.date && (
                                <Text style={[styles.postedMeta, { color: colors.textSecondary }]}>
                                    Lost {complaint.date}
                                </Text>
                            )}
                        </View>

                        <Text style={[styles.itemName, { color: colors.text }]}>{complaint.name}</Text>
                        {!!complaint.description && (
                            <Text style={[styles.description, { color: colors.textSecondary }]}>
                                {complaint.description}
                            </Text>
                        )}
                    </View>
                </View>

                {/* Key Attributes 2-Column Grid */}
                <View style={styles.attrGrid}>
                    <View style={[styles.attrCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <Text style={[styles.attrLabel, { color: colors.textSecondary }]}>Last seen</Text>
                        <Text style={[styles.attrValue, { color: colors.text }]} numberOfLines={2}>
                            {complaint.location}
                        </Text>
                        <TouchableOpacity onPress={handleOpenMap} style={styles.inlineMapLink}>
                            <MapPin size={13} color={colors.primary} />
                            <Text style={{ color: colors.primary, fontSize: 12.5, fontWeight: '600' }}>Open on Map</Text>
                            <ExternalLink size={12} color={colors.primary} />
                        </TouchableOpacity>
                    </View>

                    <View style={[styles.attrCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <Text style={[styles.attrLabel, { color: colors.textSecondary }]}>Posted by</Text>
                        <Text style={[styles.attrValue, { color: colors.text }]} numberOfLines={1}>
                            {posterName}
                        </Text>
                        <View style={styles.inlineMapLink}>
                            <Calendar size={13} color={colors.secondary} />
                            <Text style={{ color: colors.secondary, fontSize: 12.5, fontWeight: '600' }}>
                                {complaint.category || 'Verified Listing'}
                            </Text>
                        </View>
                    </View>
                </View>

                {/* In-App Chat & Verified Tip Card */}
                {complaint.userId && complaint.userId !== user?.id && (
                    <View style={[styles.tipCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <View style={styles.tipHeader}>
                            <View style={[styles.tipShieldCircle, { backgroundColor: colors.secondaryContainer }]}>
                                <ShieldCheck size={20} color={colors.secondaryText} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={[styles.tipTitle, { color: colors.text }]}>In-App Verified Tip & Contact</Text>
                                <Text style={[styles.tipSub, { color: colors.textSecondary }]}>
                                    {complaint.exposePhoneNumber && complaint.contactInfo
                                        ? 'Owner opted to share direct phone or coordinate safely in-app.'
                                        : 'Your phone number stays private. Coordinate safely in-app.'}
                                </Text>
                            </View>
                        </View>

                        {!token || !user ? (
                            <View style={[styles.loginGateBox, { backgroundColor: colors.surfaceVariant }]}>
                                <Lock size={16} color={colors.primary} />
                                <Text style={{ flex: 1, color: colors.text, fontSize: 13, fontWeight: '600' }}>
                                    Sign in to send tips, chat, or call the owner.
                                </Text>
                                <TouchableOpacity
                                    style={[styles.loginGateBtn, { backgroundColor: colors.primary }]}
                                    onPress={() =>
                                        router.push({
                                            pathname: '/auth/login',
                                            params: {
                                                redirect: `/founder/complaint-detail?id=${complaint.id}`,
                                                hint: 'Sign in to message or call the lost item owner.',
                                            },
                                        } as never)
                                    }
                                >
                                    <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>Log In</Text>
                                </TouchableOpacity>
                            </View>
                        ) : (
                            <>
                                <AppTextInput
                                    multiline
                                    numberOfLines={2}
                                    value={tipText}
                                    onChangeText={setTipText}
                                    placeholder="Write a sighting or verified tip message..."
                                    style={[
                                        styles.tipInput,
                                        { backgroundColor: colors.surfaceLow, color: colors.text, borderColor: colors.border },
                                    ]}
                                />

                                {tipSent && (
                                    <View style={[styles.sentBanner, { backgroundColor: colors.secondaryContainer }]}>
                                        <Text style={{ color: colors.secondaryText, fontSize: 12.5, fontWeight: '600' }}>
                                            Verified tip sent! Opening chat...
                                        </Text>
                                    </View>
                                )}

                                <TouchableOpacity
                                    style={[styles.sendTipBtn, { backgroundColor: colors.primary }]}
                                    onPress={handleSendQuickTip}
                                    disabled={tipSending}
                                >
                                    <Send size={17} color="#FFFFFF" />
                                    <Text style={styles.sendTipBtnText}>
                                        {tipSending ? 'Opening Chat...' : tipText.trim() ? 'Send Verified Tip' : 'Message Owner'}
                                    </Text>
                                </TouchableOpacity>

                                <View style={styles.callRow}>
                                    {complaint.exposePhoneNumber && complaint.contactInfo && (
                                        <TouchableOpacity
                                            style={[styles.callPillBtn, { backgroundColor: colors.secondary }]}
                                            onPress={handleDirectCall}
                                        >
                                            <PhoneCall size={16} color="#FFFFFF" />
                                            <Text style={styles.callPillText}>Direct: {complaint.contactInfo}</Text>
                                        </TouchableOpacity>
                                    )}
                                    <TouchableOpacity
                                        style={[styles.callPillBtn, { backgroundColor: colors.surfaceLow, borderWidth: 1, borderColor: colors.border }]}
                                        onPress={handleCall}
                                    >
                                        <Phone size={16} color={colors.secondary} />
                                        <Text style={[styles.callPillText, { color: colors.text }]}>In-App Call</Text>
                                    </TouchableOpacity>
                                </View>
                            </>
                        )}
                    </View>
                )}

                {CONFIG.ENABLE_PAYMENT && !isResolved && (
                    <View style={styles.actions}>
                        <Button
                            title="Notify Owner"
                            onPress={() => setNotifyModalVisible(true)}
                            style={{ flex: 1 }}
                            variant="primary"
                        />
                    </View>
                )}
            </ScrollView>

            <NotifyOwnerModal
                visible={notifyModalVisible}
                onClose={() => setNotifyModalVisible(false)}
                onSubmit={handleNotify}
                loading={notifyLoading}
                userItems={userItems}
                preselectedItemId={prefillFromItemId}
            />

            <ZoomableImageModal
                visible={!!zoomImageUri}
                uri={zoomImageUri}
                onClose={() => setZoomImageUri(null)}
            />

            <FloatingDock activeTab="home" />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    topHeader: {
        paddingHorizontal: 16,
        paddingVertical: 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    circleBtn: {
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
    caseCodeText: {
        fontSize: 12.5,
        fontWeight: '600',
        fontFamily: Platform.OS === 'web' ? '"IBM Plex Mono", monospace' : 'monospace',
    },
    content: {
        paddingHorizontal: 16,
        paddingTop: 6,
        gap: 14,
    },
    desktopContent: {
        maxWidth: 820,
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: 24,
        paddingTop: 24,
        paddingBottom: 48,
    },
    heroCard: {
        borderRadius: 22,
        borderWidth: 1,
        overflow: 'hidden',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.06,
        shadowRadius: 20,
        elevation: 3,
    },
    imageContainer: {
        position: 'relative',
    },
    imageScrollContent: {
        gap: 0,
    },
    scrollImage: {
        height: 230,
    },
    pagination: {
        position: 'absolute',
        bottom: 12,
        right: 12,
        backgroundColor: 'rgba(15,23,42,0.72)',
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 9999,
    },
    paginationText: {
        color: '#FFFFFF',
        fontSize: 11.5,
        fontWeight: '600',
    },
    heroBody: {
        padding: 18,
        gap: 8,
    },
    heroMetaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 8,
    },
    badgePill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        borderRadius: 9999,
        paddingHorizontal: 11,
        paddingVertical: 4,
    },
    badgeText: {
        fontSize: 12,
        fontWeight: '700',
    },
    postedMeta: {
        fontSize: 12.5,
    },
    itemName: {
        fontSize: 24,
        fontWeight: '700',
        letterSpacing: -0.3,
    },
    description: {
        fontSize: 14.5,
        lineHeight: 21,
    },
    attrGrid: {
        flexDirection: 'row',
        gap: 12,
    },
    attrCard: {
        flex: 1,
        borderRadius: 20,
        borderWidth: 1,
        padding: 14,
        gap: 4,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    attrLabel: {
        fontSize: 12,
        fontWeight: '600',
    },
    attrValue: {
        fontSize: 15,
        fontWeight: '700',
    },
    inlineMapLink: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        marginTop: 4,
    },
    tipCard: {
        borderRadius: 22,
        borderWidth: 1,
        padding: 18,
        gap: 12,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.06,
        shadowRadius: 20,
        elevation: 3,
    },
    tipHeader: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
    },
    tipShieldCircle: {
        width: 38,
        height: 38,
        borderRadius: 19,
        alignItems: 'center',
        justifyContent: 'center',
    },
    tipTitle: {
        fontSize: 16,
        fontWeight: '700',
    },
    tipSub: {
        fontSize: 13,
        lineHeight: 18,
        marginTop: 2,
    },
    loginGateBox: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        padding: 12,
        borderRadius: 16,
    },
    loginGateBtn: {
        borderRadius: 9999,
        paddingHorizontal: 14,
        paddingVertical: 8,
    },
    tipInput: {
        borderRadius: 14,
        borderWidth: 1,
        padding: 12,
        minHeight: 72,
        fontSize: 14,
        textAlignVertical: 'top',
    },
    sentBanner: {
        borderRadius: 12,
        paddingHorizontal: 12,
        paddingVertical: 8,
    },
    sendTipBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        borderRadius: 9999,
        paddingVertical: 14,
    },
    sendTipBtnText: {
        color: '#FFFFFF',
        fontSize: 14.5,
        fontWeight: '700',
    },
    callRow: {
        flexDirection: 'row',
        gap: 10,
    },
    callPillBtn: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        borderRadius: 9999,
        paddingVertical: 11,
    },
    callPillText: {
        color: '#FFFFFF',
        fontSize: 13,
        fontWeight: '700',
    },
    actions: {
        flexDirection: 'row',
        gap: 12,
        marginTop: 4,
    },
});
