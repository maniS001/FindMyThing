import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AlertCircle, ArrowLeft, Calendar, Lock, PackageCheck, ShieldCheck } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../../../components/Button';
import CaptchaWidget, { CaptchaRef } from '../../../components/CaptchaWidget';
import DesktopNavbar from '../../../components/DesktopNavbar';
import FloatingDock from '../../../components/FloatingDock';
import CustomImagePicker from '../../../components/ImagePicker';
import Input from '../../../components/Input';
import PaymentModal from '../../../components/PaymentModal';
import { CONFIG } from '../../../constants/config';
import { API_URL } from '../../../constants/api';
import { useAuth } from '../../../contexts/AuthContext';
import { useTheme } from '../../../contexts/ThemeContext';
import { getItemById, Item } from '../../../store';
import { showAlert } from '../../../utils/alert';

export default function ClaimItem() {
    const { id, fromSearch } = useLocalSearchParams<{ id: string; fromSearch?: string }>();
    const { colors } = useTheme();
    const { token } = useAuth();
    const router = useRouter();
    const { width } = useWindowDimensions();
    const IMAGE_WIDTH = Math.min(width - 80, 800);
    const [item, setItem] = useState<Item | null>(null);
    const [loading, setLoading] = useState(true);

    // Flow State
    const [isClaiming, setIsClaiming] = useState(false);

    useEffect(() => {
        const fetchItem = async () => {
            if (id) {
                const fetchedItem = await getItemById(id);
                setItem(fetchedItem);
            }
            setLoading(false);
        };
        fetchItem();
    }, [id]);

    const [answers, setAnswers] = useState<{ [key: number]: string }>({});
    const [proofImages, setProofImages] = useState<string[]>([]);
    const [isVerified, setIsVerified] = useState(false);
    const [showPaymentModal, setShowPaymentModal] = useState(false);
    const [isPaid, setIsPaid] = useState(false);

    const [isCaptchaVerified, setIsCaptchaVerified] = useState(!CONFIG.CAPTCHA_ENABLED);
    const [captchaLoading, setCaptchaLoading] = useState(false);
    const [captchaError, setCaptchaError] = useState('');
    const captchaRef = useRef<CaptchaRef>(null);

    const [isSemanticPhase, setIsSemanticPhase] = useState(false);
    const [followUpQuestions, setFollowUpQuestions] = useState<string[]>([]);
    const [followUpAnswers, setFollowUpAnswers] = useState<{ [key: number]: string }>({});
    const [showSuccess, setShowSuccess] = useState(false);

    if (loading) {
        return (
            <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
                <View style={styles.center}>
                    <Text style={{ color: colors.text }}>Loading...</Text>
                </View>
            </SafeAreaView>
        );
    }

    if (!item) {
        return (
            <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
                <View style={styles.center}>
                    <Text style={{ color: colors.text }}>Item not found</Text>
                </View>
            </SafeAreaView>
        );
    }

    const handleCaptchaSubmit = () => {
        if (!captchaRef.current?.isFilled()) {
            setCaptchaError('Please enter the CAPTCHA answer.');
            return;
        }
        setCaptchaLoading(true);
        setCaptchaError('');

        const isCorrect = captchaRef.current.validate();
        if (isCorrect) {
            setIsCaptchaVerified(true);
        } else {
            setCaptchaError('Incorrect answer. Please try again.');
            captchaRef.current?.refresh();
        }
        setCaptchaLoading(false);
    };

    const handleVerify = async () => {
        if (isSemanticPhase) {
            const allFilled = followUpQuestions.every((_, i) => (followUpAnswers[i] || '').trim().length > 0);
            if (!allFilled) {
                showAlert('Incomplete', 'Please answer all follow-up questions.');
                return;
            }
            setLoading(true);
            try {
                const payload = followUpQuestions.map((q, i) => ({
                    question: q,
                    correctAnswer: 'Verify logically using founder report context.',
                    userAnswer: followUpAnswers[i] || '',
                }));
                const res = await fetch(`${API_URL}/ai/validate-answers`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    },
                    body: JSON.stringify({ 
                        questions: payload,
                        founderReportData: { name: item.name, description: item.description }
                    }),
                });
                const resultData = await res.json();
                if (resultData.status === 'exact' || resultData.status === 'semantic') {
                    setIsVerified(true);
                    if (CONFIG.ENABLE_PAYMENT) {
                        setShowPaymentModal(true);
                    } else {
                        await handlePaymentSuccess();
                    }
                } else {
                    showAlert('Verification Failed', resultData.reason || 'Answers are incorrect.');
                    setIsSemanticPhase(false);
                    setFollowUpQuestions([]);
                    setFollowUpAnswers([]);
                }
            } catch {
                showAlert('Error', 'Verification failed.');
            } finally {
                setLoading(false);
            }
            return;
        }

        const allFilled = item.questions.every((_, i) => (answers[i] || '').trim().length > 0);
        if (!allFilled) {
            showAlert('Incomplete', 'Please answer all security questions.');
            return;
        }

        setLoading(true);
        try {
            const payload = item.questions.map((q, i) => ({
                question: q.question,
                correctAnswer: q.answer,
                userAnswer: answers[i] || '',
            }));

            const res = await fetch(`${API_URL}/ai/validate-answers`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: JSON.stringify({ 
                    questions: payload,
                    founderReportData: { name: item.name, description: item.description }
                }),
            });
            const resultData = await res.json();

            if (resultData.status === 'exact') {
                setIsVerified(true);
                if (CONFIG.ENABLE_PAYMENT) {
                    setShowPaymentModal(true);
                } else {
                    await handlePaymentSuccess();
                }
            } else if (resultData.status === 'semantic') {
                setFollowUpQuestions(resultData.followUpQuestions || []);
                setIsSemanticPhase(true);
            } else {
                showAlert('Verification Failed', resultData.reason || 'Answers are incorrect.');
            }
        } catch (e) {
            // Fallback to exact matching
            const allCorrect = item.questions.every((q, index) => {
                const userAnswer = answers[index] || '';
                return userAnswer.toLowerCase().trim() === q.answer.toLowerCase().trim();
            });

            if (allCorrect) {
                setIsVerified(true);
                if (CONFIG.ENABLE_PAYMENT) {
                    setShowPaymentModal(true);
                } else {
                    await handlePaymentSuccess();
                }
            } else {
                showAlert('❌ Incorrect Answer', 'One or more answers are incorrect. Please try again.');
            }
        } finally {
            setLoading(false);
        }
    };

    const handlePaymentSuccess = async () => {
        setShowPaymentModal(false);
        setIsPaid(true);

        if (item?.id && token) {
            let complaintDraft: any = null;
            if (fromSearch === '1') {
                try {
                    const rawDraft = await AsyncStorage.getItem('pendingSearchComplaintDraft');
                    if (rawDraft) {
                        complaintDraft = JSON.parse(rawDraft);
                        if (Array.isArray(complaintDraft?.imageUris) && complaintDraft.imageUris.length > 0) {
                            try {
                                const { convertImagesToBase64 } = await import('../../../utils/imageUtils');
                                complaintDraft.imageUris = await convertImagesToBase64(complaintDraft.imageUris);
                            } catch {
                                complaintDraft.imageUris = [];
                            }
                        }
                    }
                    await AsyncStorage.removeItem('pendingSearchComplaintDraft');
                } catch {}
            }

            await fetch(`${API_URL}/items/${item.id}/mark-verified`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify(complaintDraft ? { complaintDraft } : {}),
            }).catch(() => {});
        }

        // Navigate to success page with founder contact & in-app chat/call details
        router.push({
            pathname: '/success',
            params: {
                type: CONFIG.ENABLE_PAYMENT ? 'payment' : 'verification',
                contactInfo: item?.contactInfo || '',
                itemId: item?.id || '',
                founderUserId: item?.userId || '',
                founderName: (item as any)?.user?.name || 'Founder',
            }
        });
    };

    // Parse images safely
    let images: string[] = [];
    if (item.imageUris && Array.isArray(item.imageUris)) {
        images = item.imageUris;
    } else if (typeof item.imageUris === 'string') {
        try {
            // @ts-ignore
            if (item.imageUris.startsWith('[')) {
                // @ts-ignore
                const parsed = JSON.parse(item.imageUris);
                if (Array.isArray(parsed)) images = parsed;
            } else {
                // @ts-ignore
                images = [item.imageUris];
            }
        } catch (e) {
            // @ts-ignore
            images = [item.imageUris];
        }
    }

    if (images.length === 0 && item.imageUri) {
        images = [item.imageUri];
    }

    const isDesktopWeb = Platform.OS === 'web' && width >= 960;
    const itemCaseCode = `FOUND #${String(item.id || '').slice(-6).toUpperCase()}`;

    // View 1: Item Details (Before Claiming)
    if (!isClaiming) {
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
                        <Text style={[styles.caseCodeText, { color: colors.textSecondary }]}>{itemCaseCode}</Text>
                        <View style={{ width: 40 }} />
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
                    <View style={[styles.heroCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        {images.length > 0 && (
                            <View style={[styles.secureBanner, { backgroundColor: colors.surfaceContainer }]}>
                                <View style={[styles.secureCircle, { backgroundColor: colors.surface }]}>
                                    <Lock size={22} color={colors.primary} />
                                </View>
                                <Text style={[styles.secureTitle, { color: colors.text }]}>
                                    Photo Protected Until Verified
                                </Text>
                                <Text style={[styles.secureSub, { color: colors.textSecondary }]}>
                                    Answer the founder's ownership check questions to unlock the full item photo and contact.
                                </Text>
                            </View>
                        )}

                        <View style={styles.heroBody}>
                            <View style={styles.heroMetaRow}>
                                <View style={[styles.badgePill, { backgroundColor: colors.surfaceVariant }]}>
                                    <PackageCheck size={14} color={colors.primary} />
                                    <Text style={[styles.badgePillText, { color: colors.primary }]}>Found • Verify Owner</Text>
                                </View>
                                {!!item.date && (
                                    <Text style={[styles.postedMeta, { color: colors.textSecondary }]}>Found {item.date}</Text>
                                )}
                            </View>

                            <Text style={[styles.itemName, { color: colors.text }]}>{item.name}</Text>
                            {!!item.description && (
                                <Text style={[styles.description, { color: colors.textSecondary }]}>{item.description}</Text>
                            )}
                        </View>
                    </View>

                    {/* Key Attributes 2-Column Grid */}
                    <View style={styles.attrGrid}>
                        <View style={[styles.attrCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            <Text style={[styles.attrLabel, { color: colors.textSecondary }]}>Found location</Text>
                            <Text style={[styles.attrValue, { color: colors.text }]} numberOfLines={2}>
                                {item.location}
                            </Text>
                            <Text style={{ color: colors.primary, fontSize: 12, fontWeight: '600', marginTop: 2 }}>
                                Exact location hidden until verified
                            </Text>
                        </View>

                        <View style={[styles.attrCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            <Text style={[styles.attrLabel, { color: colors.textSecondary }]}>Category</Text>
                            <Text style={[styles.attrValue, { color: colors.text }]} numberOfLines={1}>
                                {item.category || 'Item'}
                            </Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 }}>
                                <Calendar size={13} color={colors.secondary} />
                                <Text style={{ color: colors.secondary, fontSize: 12, fontWeight: '600' }}>
                                    {item.date || 'Recently'}
                                </Text>
                            </View>
                        </View>
                    </View>

                    {/* Claim CTA Card */}
                    <View style={[styles.tipCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <View style={styles.tipHeader}>
                            <View style={[styles.tipShieldCircle, { backgroundColor: colors.secondaryContainer }]}>
                                <ShieldCheck size={20} color={colors.secondaryText} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={[styles.tipTitle, { color: colors.text }]}>Answer Check to Claim</Text>
                                <Text style={[styles.tipSub, { color: colors.textSecondary }]}>
                                    Answer the verification check set by the finder to reveal contact details and start chat.
                                </Text>
                            </View>
                        </View>

                        <Button
                            title={token ? 'Claim This Item' : 'Log In to Claim This Item'}
                            onPress={() => {
                                if (!token) {
                                    const redirectPath = `/victim/claim/${id}${fromSearch ? `?fromSearch=${fromSearch}` : ''}`;
                                    router.push({
                                        pathname: '/auth/login',
                                        params: { redirect: redirectPath, hint: 'Sign in to claim this item.' },
                                    } as never);
                                    return;
                                }
                                setIsClaiming(true);
                            }}
                        />
                    </View>
                </ScrollView>

                <FloatingDock activeTab="home" />
            </SafeAreaView>
        );
    }

    // View 2: Claim Verification Flow
    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={isDesktopWeb ? ['bottom'] : ['top']}>
            {isDesktopWeb ? (
                <DesktopNavbar activeRoute="home" />
            ) : (
                <View style={[styles.topHeader, { backgroundColor: colors.background }]}>
                    <TouchableOpacity
                        style={[styles.circleBtn, { backgroundColor: colors.surface }]}
                        onPress={() => setIsClaiming(false)}
                    >
                        <ArrowLeft size={20} color={colors.text} />
                    </TouchableOpacity>
                    <Text style={[styles.caseCodeText, { color: colors.textSecondary }]}>CLAIM VERIFICATION</Text>
                    <View style={{ width: 40 }} />
                </View>
            )}
            <PaymentModal
                visible={showPaymentModal}
                onClose={() => setShowPaymentModal(false)}
                onSuccess={handlePaymentSuccess}
            />

            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={{ flex: 1 }}
                keyboardVerticalOffset={!isCaptchaVerified ? 100 : 0}
                enabled
            >
                <ScrollView
                    contentContainerStyle={[styles.content, isDesktopWeb && styles.desktopContent]}
                    keyboardShouldPersistTaps="handled"
                >
                    <View style={[styles.headerRow, { marginBottom: 12 }]}>
                        <Text style={[styles.pageTitle, { color: colors.text }]}>Claim Verification</Text>
                    </View>

                    {!isCaptchaVerified ? (
                        <View style={styles.verificationSection}>
                            <View style={styles.warningBox}>
                                <AlertCircle size={24} color="#B45309" />
                                <Text style={styles.warningText}>
                                    Complete the security check to proceed with claiming this item.
                                </Text>
                            </View>

                            <CaptchaWidget ref={captchaRef} />
                            
                            {!!captchaError && (
                                <Text style={{ color: colors.error, fontSize: 14, marginTop: 4 }}>{captchaError}</Text>
                            )}

                            <Button
                                title="Verify CAPTCHA"
                                onPress={handleCaptchaSubmit}
                                loading={captchaLoading}
                                style={{ marginTop: 12 }}
                            />
                        </View>
                    ) : (
                        <View style={styles.verificationSection}>
                            <View style={styles.warningBox}>
                                <AlertCircle size={24} color="#B45309" />
                                <Text style={styles.warningText}>
                                    {isSemanticPhase 
                                        ? "Your answers were close! To be absolutely sure, please answer these final specific questions about the item."
                                        : "To prevent fraud, you must answer the security questions set by the founder to reveal their contact info."}
                                </Text>
                            </View>

                            {!isSemanticPhase && (
                                <CustomImagePicker
                                    label="Upload Proof (Optional)"
                                    onImagesSelected={setProofImages}
                                    initialImages={proofImages}
                                />
                            )}

                            {isSemanticPhase ? (
                                followUpQuestions.map((q, index) => (
                                    <View key={`followup-${index}`} style={{ marginTop: 16 }}>
                                        <Text style={[styles.questionLabel, { color: colors.textSecondary }]}>Follow-up {index + 1}:</Text>
                                        <Text style={[styles.question, { color: colors.text }]}>{q}</Text>
                                        <Input
                                            label="Your Answer"
                                            placeholder="Type your answer here..."
                                            value={followUpAnswers[index] || ''}
                                            onChangeText={(text) => setFollowUpAnswers({ ...followUpAnswers, [index]: text })}
                                        />
                                    </View>
                                ))
                            ) : (
                                item.questions.map((q, index) => (
                                    <View key={`q-${index}`} style={{ marginTop: 16 }}>
                                        <Text style={[styles.questionLabel, { color: colors.textSecondary }]}>Question {index + 1}:</Text>
                                        <Text style={[styles.question, { color: colors.text }]}>{q.question}</Text>
                                        <Input
                                            label="Your Answer"
                                            placeholder="Type your answer here..."
                                            value={answers[index] || ''}
                                            onChangeText={(text) => setAnswers({ ...answers, [index]: text })}
                                        />
                                    </View>
                                ))
                            )}

                            <Button
                                title={loading ? "Verifying..." : "Verify & Claim"}
                                onPress={handleVerify}
                                disabled={loading}
                                style={{ marginTop: 24 }}
                            />
                        </View>
                    )}
                </ScrollView>
            </KeyboardAvoidingView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    center: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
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
        paddingTop: 8,
        paddingBottom: 40,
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
    secureBanner: {
        paddingVertical: 28,
        paddingHorizontal: 24,
        alignItems: 'center',
        gap: 6,
    },
    secureCircle: {
        width: 52,
        height: 52,
        borderRadius: 26,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 4,
    },
    secureTitle: {
        fontSize: 16,
        fontWeight: '700',
        textAlign: 'center',
    },
    secureSub: {
        fontSize: 13,
        textAlign: 'center',
        lineHeight: 19,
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
    badgePillText: {
        fontSize: 12,
        fontWeight: '700',
    },
    postedMeta: {
        fontSize: 12.5,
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
    tipCard: {
        borderRadius: 22,
        borderWidth: 1,
        padding: 18,
        gap: 14,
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
    headerRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
    },
    pageTitle: {
        fontSize: 24,
        fontWeight: '700',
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
    verificationSection: {
        gap: 8,
    },
    warningBox: {
        backgroundColor: '#FFFBEB',
        padding: 16,
        borderRadius: 16,
        flexDirection: 'row',
        gap: 12,
        marginBottom: 16,
        borderWidth: 1,
        borderColor: '#FEF3C7',
    },
    warningText: {
        flex: 1,
        color: '#92400E',
        fontSize: 14,
        lineHeight: 20,
    },
    questionLabel: {
        fontSize: 14,
        fontWeight: '600',
        textTransform: 'uppercase',
        letterSpacing: 0.5,
    },
    question: {
        fontSize: 20,
        fontWeight: '700',
        marginBottom: 8,
    },
});
