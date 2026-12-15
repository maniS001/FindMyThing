import auth, { FirebaseAuthTypes } from '@react-native-firebase/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View, Modal, TouchableOpacity, FlatList, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronDown, Compass, Handshake, ShieldCheck } from 'lucide-react-native';
import AppTextInput from '../../components/AppTextInput';
import Button from '../../components/Button';
import Input from '../../components/Input';
import { API_URL } from '../../constants/api';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useKeyboardVisible } from '../../hooks/useKeyboardVisible';
import { authWeb } from '../../utils/firebaseWeb';
import { RecaptchaVerifier, signInWithPhoneNumber as signInWithPhoneNumberWeb } from 'firebase/auth';
export default function Login() {
    const { colors } = useTheme();
    const { login } = useAuth();
    const router = useRouter();
    const { width } = useWindowDimensions();
    const isDesktopWeb = Platform.OS === 'web' && width >= 960;
    const { redirect, hint } = useLocalSearchParams<{ redirect?: string; hint?: string }>();
    const isKeyboardVisible = useKeyboardVisible();

    useEffect(() => {
        if (redirect && typeof redirect === 'string') {
            AsyncStorage.setItem('pendingPostLoginRedirect', redirect).catch(() => {});
        }
    }, [redirect]);

    const COUNTRIES = [
        { code: '+91', country: 'India', flag: '🇮🇳' },
        { code: '+1', country: 'USA/Canada', flag: '🇺🇸' },
        { code: '+44', country: 'UK', flag: '🇬🇧' },
        { code: '+61', country: 'Australia', flag: '🇦🇺' },
        { code: '+971', country: 'UAE', flag: '🇦🇪' },
        { code: '+65', country: 'Singapore', flag: '🇸🇬' },
    ];

    const [step, setStep] = useState<'phone' | 'otp'>('phone');
    const [selectedCountry, setSelectedCountry] = useState(COUNTRIES[0]);
    const [showCountryPicker, setShowCountryPicker] = useState(false);
    const [phone, setPhone] = useState('');
    const [isPhoneFocused, setIsPhoneFocused] = useState(false);
    const [otp, setOtp] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [timer, setTimer] = useState(0);
    const [confirmation, setConfirmation] = useState<FirebaseAuthTypes.ConfirmationResult | null>(null);
    const verificationIdRef = useRef<string | null>(null);
    const isVerifyingRef = useRef(false);
    const handleVerifyOtpRef = useRef<(overrideCode?: string) => void>(() => {});
    const exchangeRef = useRef<(fbUser: any) => Promise<void>>(async () => {});
    const stepRef = useRef<'phone' | 'otp'>('phone');
    const lastFormattedPhoneRef = useRef('');
    const phoneRef = useRef(phone);
    phoneRef.current = phone;
    stepRef.current = step;

    useEffect(() => {
        let interval: ReturnType<typeof setInterval>;
        if (timer > 0) {
            interval = setInterval(() => setTimer((prev) => prev - 1), 1000);
        }
        return () => clearInterval(interval);
    }, [timer]);

    const mapFirebaseAuthError = (e: any): string => {
        const code = e?.code || '';
        const msg = String(e?.message || '');
        if (code === 'auth/network-request-failed' || msg.toLowerCase().includes('network error')) {
            return 'Network error while contacting verification servers. Please check your internet connection and try again.';
        }
        if (code === 'auth/missing-client-identifier' || msg.includes('missing-client-identifier') || code === 'auth/missing-app-credential' || code === 'auth/app-not-authorized') {
            return 'App verification failed (Play Integrity / reCAPTCHA check did not complete for this build). Ensure this build\'s SHA-256 fingerprint is added in Firebase Console and try again.';
        }
        if (code === 'auth/too-many-requests') {
            return 'Too many OTP attempts for this number. Please wait before trying again or use another phone number.';
        }
        if (code === 'auth/invalid-phone-number') {
            return 'Invalid phone number. Please check and try again.';
        }
        return e?.message || 'Failed to send OTP. Please try again.';
    };

    const exchangeFirebaseUserAndLogin = useCallback(async (firebaseUser: any) => {
        if (!firebaseUser) return;
        const firebaseIdToken = await firebaseUser.getIdToken();
        const pushToken = await AsyncStorage.getItem('expoPushToken');

        const response = await fetch(`${API_URL}/auth/phone-login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ firebaseIdToken, pushToken }),
        });

        const responseText = await response.text();
        let data: any = {};
        try {
            data = JSON.parse(responseText);
        } catch {
            console.error('Non-JSON server response:', responseText);
            throw new Error(`Server returned error (${response.status}): ${responseText.substring(0, 100)}`);
        }

        if (!response.ok) {
            if (data.error && data.error.includes('Name is required to register')) {
                router.replace({
                    pathname: '/onboarding',
                    params: { firebaseIdToken, phone: phoneRef.current.trim() }
                });
                return;
            }
            const errorMessage = data.details ? `${data.error}: ${data.details}` : (data.error || 'Login failed');
            throw new Error(errorMessage);
        }

        await login(data.token, data.user);
    }, [login, router]);

    const handleSendOtp = async () => {
        setError('');
        setMessage('');
        // Format to strict Firebase E.164 format by stripping all spaces
        const formattedPhone = (selectedCountry.code + phone).replace(/\s+/g, '');

        if (phone.trim().length < 5) {
            setError('Please enter a valid phone number');
            return;
        }

        setLoading(true);
        if (Platform.OS === 'web') {
            try {
                console.log('Web platform detected. Using Firebase Web SDK.');

                // Always recreate to avoid stale DOM node references in React
                if ((window as any).recaptchaVerifier) {
                    try { (window as any).recaptchaVerifier.clear(); } catch (e) {}
                }
                (window as any).recaptchaVerifier = new RecaptchaVerifier(authWeb, 'recaptcha-container', {
                    size: 'invisible'
                });
                const appVerifier = (window as any).recaptchaVerifier;

                const confirmationResult = await signInWithPhoneNumberWeb(authWeb, formattedPhone, appVerifier);
                setConfirmation(confirmationResult as any);
                setStep('otp');
                setTimer(60);
                setMessage('OTP sent successfully to your phone!');
            } catch (e: any) {
                console.error('OTP Send Error:', e);
                setError(mapFirebaseAuthError(e));
            } finally {
                setLoading(false);
            }
            return;
        }

        if (Platform.OS === 'android') {
            const isResend = lastFormattedPhoneRef.current === formattedPhone && confirmation !== null;
            lastFormattedPhoneRef.current = formattedPhone;
            try {
                // Ensure no stale Firebase session triggers onAuthStateChanged prematurely
                await auth().signOut().catch(() => {});
                const confirmationResult = await auth().signInWithPhoneNumber(formattedPhone, isResend ? true : undefined);
                setConfirmation(confirmationResult);
                verificationIdRef.current = confirmationResult?.verificationId || null;
                setStep('otp');
                setTimer(60);
                setMessage('OTP sent! Please check your SMS messages and enter the 6-digit code.');
            } catch (e: any) {
                console.error('OTP Send Error:', e);
                setError(mapFirebaseAuthError(e));
            } finally {
                setLoading(false);
            }
            return;
        }

        try {
            const confirmationResult = await auth().signInWithPhoneNumber(formattedPhone);
            setConfirmation(confirmationResult);
            setStep('otp');
            setTimer(60);
            setMessage('OTP sent successfully!');
        } catch (e: any) {
            console.error('OTP Send Error:', e);
            setError(mapFirebaseAuthError(e));
        } finally {
            setLoading(false);
        }
    };

    const handleVerifyOtp = useCallback(async (overrideCode?: string) => {
        const code = typeof overrideCode === 'string' ? overrideCode : otp;
        setError('');
        if (code.length !== 6) {
            setError('Please enter the 6-digit OTP');
            return;
        }
        if (!confirmation && !verificationIdRef.current) {
            setError('Session expired. Please resend OTP.');
            return;
        }
        if (isVerifyingRef.current) return;

        isVerifyingRef.current = true;
        setLoading(true);
        try {
            let userCredential: any;
            if (confirmation) {
                userCredential = await confirmation.confirm(code);
            } else if (verificationIdRef.current) {
                const credential = auth.PhoneAuthProvider.credential(verificationIdRef.current, code);
                userCredential = await auth().signInWithCredential(credential);
            }
            await exchangeFirebaseUserAndLogin(userCredential?.user);
        } catch (e: any) {
            console.error('OTP Verify Error:', e);
            setError(e.message || 'Invalid OTP or Login Failed.');
        } finally {
            isVerifyingRef.current = false;
            setLoading(false);
        }
    }, [confirmation, exchangeFirebaseUserAndLogin, otp]);

    handleVerifyOtpRef.current = handleVerifyOtp;
    exchangeRef.current = exchangeFirebaseUserAndLogin;

    useEffect(() => {
        if (Platform.OS !== 'android') return;
        const authSub = auth().onAuthStateChanged(async (fbUser) => {
            if (fbUser && stepRef.current === 'otp' && !isVerifyingRef.current) {
                isVerifyingRef.current = true;
                setLoading(true);
                try {
                    await exchangeRef.current(fbUser);
                } catch (err: any) {
                    setError(err?.message || 'Verification failed. Please try again.');
                } finally {
                    isVerifyingRef.current = false;
                    setLoading(false);
                }
            }
        });
        return () => {
            authSub();
        };
    }, []);

    const formatTime = (seconds: number) => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    const LoginFormCard = (
        <View style={[styles.formCard, !isDesktopWeb && { backgroundColor: colors.surface, borderColor: colors.border }]}>
            {!!error && (
                <View style={[styles.errorBox, { backgroundColor: colors.errorContainer, borderColor: colors.error }]}>
                    <Text style={[styles.errorText, { color: colors.errorText }]}>{error}</Text>
                </View>
            )}
            {!!message && (
                <View style={[styles.messageBox, { backgroundColor: colors.secondaryContainer, borderColor: colors.secondary }]}>
                    <Text style={[styles.messageText, { color: colors.secondaryText }]}>{message}</Text>
                </View>
            )}
            {Platform.OS === 'web' && <View nativeID="recaptcha-container" />}

            {step === 'phone' ? (
                <>
                    <View style={styles.phoneInputContainer}>
                        <Text style={[styles.inputLabel, { color: colors.text }]}>Mobile number</Text>
                        <View
                            style={[
                                styles.phoneRow,
                                {
                                    backgroundColor: colors.surfaceLow,
                                    borderColor: error ? colors.error : (isPhoneFocused ? colors.primary : colors.border),
                                    borderWidth: isPhoneFocused ? 2 : 1,
                                },
                            ]}
                        >
                            <TouchableOpacity
                                style={styles.countryPickerButton}
                                onPress={() => setShowCountryPicker(true)}
                            >
                                <Text style={[styles.countryCodeText, { color: colors.text }]}>
                                    {selectedCountry.flag} {selectedCountry.code}
                                </Text>
                                <ChevronDown size={15} color={colors.textSecondary} style={{ marginLeft: 4 }} />
                            </TouchableOpacity>

                            <View style={[styles.divider, { backgroundColor: colors.border }]} />

                            <AppTextInput
                                style={[styles.phoneInput, { color: colors.text }]}
                                value={phone}
                                onChangeText={(v) => { setPhone(v); setError(''); }}
                                placeholder="Phone number"
                                keyboardType="phone-pad"
                                onFocus={() => setIsPhoneFocused(true)}
                                onBlur={() => setIsPhoneFocused(false)}
                            />
                        </View>
                    </View>
                    <Button
                        title="Send Verification Code"
                        onPress={handleSendOtp}
                        loading={loading}
                        style={styles.button}
                    />
                </>
            ) : (
                <>
                    <Text style={[styles.infoText, { color: colors.textSecondary }]}>
                        Enter the 6-digit code sent to {selectedCountry.code} {phone}. Check Spam / Blocked in Messages if needed.
                    </Text>
                    <Input
                        label="6-Digit OTP"
                        value={otp}
                        onChangeText={(v) => { setOtp(v.replace(/[^0-9]/g, '')); setError(''); }}
                        placeholder="Enter 6-digit OTP"
                        keyboardType="number-pad"
                        maxLength={6}
                    />
                    <Button
                        title="Verify & Log In"
                        onPress={handleVerifyOtp}
                        loading={loading}
                        style={styles.button}
                    />
                    <View style={styles.resendContainer}>
                        <Text style={{ color: colors.textSecondary, fontSize: 13.5 }}>
                            Didn't receive code?{' '}
                        </Text>
                        <Text
                            style={[
                                styles.resendText,
                                { color: timer > 0 ? colors.textSecondary : colors.primary },
                            ]}
                            onPress={timer === 0 && !loading ? handleSendOtp : undefined}
                        >
                            {timer > 0 ? `Resend in ${formatTime(timer)}` : 'Resend OTP'}
                        </Text>
                    </View>
                </>
            )}
        </View>
    );

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={{ flex: 1 }}
                keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}
            >
                <ScrollView
                    contentContainerStyle={[styles.scrollContent, isDesktopWeb && styles.desktopScroll]}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                >
                    {/* Minimal Header */}
                    <View style={[styles.topHeader, isDesktopWeb && styles.desktopTopHeader]}>
                        {isDesktopWeb ? (
                            <>
                                <TouchableOpacity style={styles.brandRow} onPress={() => router.replace('/')}>
                                    <View style={[styles.brandCircle, { backgroundColor: colors.primary }]}>
                                        <Compass size={20} color="#FFFFFF" />
                                    </View>
                                    <Text style={[styles.brandText, { color: colors.text }]}>FindMyThing</Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                    style={[styles.backToFeedPill, { backgroundColor: colors.surface, borderColor: colors.border }]}
                                    onPress={() => router.replace('/')}
                                >
                                    <Text style={[styles.backToFeedText, { color: colors.text }]}>Back to Feed</Text>
                                </TouchableOpacity>
                            </>
                        ) : (
                            <>
                                <TouchableOpacity
                                    style={[styles.circleBackBtn, { backgroundColor: colors.surface }]}
                                    onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
                                >
                                    <ArrowLeft size={20} color={colors.text} />
                                </TouchableOpacity>
                                <View style={styles.brandRow}>
                                    <View style={[styles.brandCircleSm, { backgroundColor: colors.primary }]}>
                                        <Compass size={17} color="#FFFFFF" />
                                    </View>
                                    <Text style={[styles.brandText, { color: colors.text }]}>FindMyThing</Text>
                                </View>
                                <View style={{ width: 40 }} />
                            </>
                        )}
                    </View>

                    {isDesktopWeb ? (
                        <View style={styles.desktopCenter}>
                            <View style={[styles.splitCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                {/* Left 5 Cols: Community Value & Trust */}
                                <View style={[styles.splitLeft, { backgroundColor: colors.surfaceVariant }]}>
                                    <View style={{ gap: 12 }}>
                                        <View style={[styles.networkPill, { backgroundColor: colors.surface }]}>
                                            <Text style={{ color: colors.primary, fontSize: 12, fontWeight: '700' }}>
                                                Verified Neighborhood Network
                                            </Text>
                                        </View>
                                        <Text style={[styles.splitHeading, { color: colors.text }]}>
                                            Reunite what matters, faster.
                                        </Text>
                                        <Text style={[styles.splitSub, { color: colors.textSecondary }]}>
                                            {hint ? String(hint) : 'Sign in with your phone number to file lost complaints, claim found belongings, and message safely.'}
                                        </Text>
                                    </View>

                                    <View style={{ gap: 14 }}>
                                        <View style={styles.featureRow}>
                                            <View style={[styles.featureCircle, { backgroundColor: colors.secondaryContainer }]}>
                                                <ShieldCheck size={17} color={colors.secondaryText} />
                                            </View>
                                            <View style={{ flex: 1 }}>
                                                <Text style={[styles.featureTitle, { color: colors.text }]}>Private In-App Chat & Calls</Text>
                                                <Text style={[styles.featureDesc, { color: colors.textSecondary }]}>
                                                    Your phone stays hidden unless you explicitly share it.
                                                </Text>
                                            </View>
                                        </View>
                                        <View style={styles.featureRow}>
                                            <View style={[styles.featureCircle, { backgroundColor: colors.bountyContainer }]}>
                                                <Handshake size={17} color={colors.bountyText} />
                                            </View>
                                            <View style={{ flex: 1 }}>
                                                <Text style={[styles.featureTitle, { color: colors.text }]}>Direct Safe Handoffs</Text>
                                                <Text style={[styles.featureDesc, { color: colors.textSecondary }]}>
                                                    Coordinate meetings and rewards directly in person.
                                                </Text>
                                            </View>
                                        </View>
                                    </View>
                                </View>

                                {/* Right 7 Cols: Auth Panel */}
                                <View style={styles.splitRight}>
                                    <View style={{ gap: 4 }}>
                                        <Text style={[styles.authCardTitle, { color: colors.text }]}>
                                            {step === 'phone' ? 'Welcome back' : 'Verify your phone'}
                                        </Text>
                                        <Text style={[styles.authCardSub, { color: colors.textSecondary }]}>
                                            Quick SMS OTP login — creates an account automatically if you're new.
                                        </Text>
                                    </View>
                                    {LoginFormCard}
                                    <View style={[styles.trustBanner, { backgroundColor: colors.surfaceLow }]}>
                                        <ShieldCheck size={18} color={colors.secondary} />
                                        <Text style={[styles.trustBannerText, { color: colors.textSecondary }]}>
                                            Your phone stays private. Neighbors reach you only through in-app chat & calls.
                                        </Text>
                                    </View>
                                </View>
                            </View>
                        </View>
                    ) : (
                        <View style={styles.mobileBody}>
                            {!isKeyboardVisible && (
                                <View style={styles.mobileWelcome}>
                                    <Text style={[styles.mobileTitle, { color: colors.text }]}>
                                        {step === 'phone' ? 'Welcome back' : 'Verify phone'}
                                    </Text>
                                    <Text style={[styles.mobileSubtitle, { color: colors.textSecondary }]}>
                                        {hint
                                            ? String(hint)
                                            : step === 'phone'
                                                ? 'Sign in with your phone number to post reports, message finders, and coordinate safe handoffs.'
                                                : 'Enter the 6-digit verification code sent via SMS.'}
                                    </Text>
                                </View>
                            )}

                            {LoginFormCard}

                            {!isKeyboardVisible && (
                                <View style={[styles.mobileTrustNote, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                    <View style={[styles.featureCircle, { backgroundColor: colors.secondaryContainer }]}>
                                        <ShieldCheck size={18} color={colors.secondaryText} />
                                    </View>
                                    <Text style={[styles.trustBannerText, { color: colors.textSecondary }]}>
                                        Your phone stays private. Neighbors reach you only through in-app chat.
                                    </Text>
                                </View>
                            )}
                        </View>
                    )}
                </ScrollView>
            </KeyboardAvoidingView>

            <Modal visible={showCountryPicker} animationType="fade" transparent={true}>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
                        <Text style={[styles.modalTitle, { color: colors.text }]}>Select Country Code</Text>
                        <FlatList
                            data={COUNTRIES}
                            keyExtractor={(item) => item.code}
                            renderItem={({ item }) => (
                                <TouchableOpacity
                                    style={[styles.countryItem, { borderBottomColor: colors.border }]}
                                    onPress={() => {
                                        setSelectedCountry(item);
                                        setShowCountryPicker(false);
                                    }}
                                >
                                    <Text style={[styles.countryItemText, { color: colors.text }]}>
                                        {item.flag} {item.country} ({item.code})
                                    </Text>
                                </TouchableOpacity>
                            )}
                        />
                        <TouchableOpacity
                            style={[styles.closeModalButton, { backgroundColor: colors.surfaceContainer }]}
                            onPress={() => setShowCountryPicker(false)}
                        >
                            <Text style={{ color: colors.text, fontWeight: 'bold' }}>Cancel</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </Modal>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    scrollContent: {
        flexGrow: 1,
        padding: 16,
        gap: 20,
    },
    desktopScroll: {
        padding: 24,
    },
    topHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
    },
    desktopTopHeader: {
        maxWidth: 1040,
        alignSelf: 'center',
        height: 64,
    },
    circleBackBtn: {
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
    brandRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    brandCircle: {
        width: 38,
        height: 38,
        borderRadius: 19,
        alignItems: 'center',
        justifyContent: 'center',
    },
    brandCircleSm: {
        width: 32,
        height: 32,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
    },
    brandText: {
        fontSize: 20,
        fontWeight: '700',
        letterSpacing: -0.3,
    },
    backToFeedPill: {
        borderRadius: 9999,
        borderWidth: 1,
        paddingHorizontal: 18,
        paddingVertical: 9,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 8,
    },
    backToFeedText: {
        fontSize: 13.5,
        fontWeight: '600',
    },
    desktopCenter: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        paddingVertical: 16,
    },
    splitCard: {
        width: '100%',
        maxWidth: 1040,
        borderRadius: 24,
        borderWidth: 1,
        overflow: 'hidden',
        flexDirection: 'row',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 16 },
        shadowOpacity: 0.08,
        shadowRadius: 48,
        elevation: 6,
    },
    splitLeft: {
        flex: 5,
        padding: 32,
        justifyContent: 'space-between',
        gap: 28,
    },
    splitRight: {
        flex: 7,
        padding: 32,
        gap: 18,
        justifyContent: 'center',
    },
    networkPill: {
        alignSelf: 'flex-start',
        borderRadius: 9999,
        paddingHorizontal: 12,
        paddingVertical: 5,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 6,
    },
    splitHeading: {
        fontSize: 28,
        fontWeight: '700',
        lineHeight: 34,
        letterSpacing: -0.4,
    },
    splitSub: {
        fontSize: 14.5,
        lineHeight: 21,
    },
    featureRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
    },
    featureCircle: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
    },
    featureTitle: {
        fontSize: 15,
        fontWeight: '700',
    },
    featureDesc: {
        fontSize: 13,
        lineHeight: 18,
        marginTop: 2,
    },
    authCardTitle: {
        fontSize: 22,
        fontWeight: '700',
    },
    authCardSub: {
        fontSize: 13.5,
    },
    mobileBody: {
        flex: 1,
        width: '100%',
        maxWidth: 420,
        alignSelf: 'center',
        gap: 18,
    },
    mobileWelcome: {
        gap: 6,
        paddingTop: 4,
    },
    mobileTitle: {
        fontSize: 28,
        fontWeight: '700',
        letterSpacing: -0.4,
    },
    mobileSubtitle: {
        fontSize: 14,
        lineHeight: 20,
    },
    formCard: {
        borderRadius: 24,
        borderWidth: 1,
        borderColor: 'transparent',
        padding: 20,
        gap: 14,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.07,
        shadowRadius: 28,
        elevation: 3,
    },
    phoneInputContainer: {
        gap: 6,
    },
    inputLabel: {
        fontSize: 13,
        fontWeight: '600',
        marginLeft: 2,
    },
    phoneRow: {
        flexDirection: 'row',
        borderRadius: 14,
        height: 52,
        alignItems: 'center',
        overflow: 'hidden',
    },
    countryPickerButton: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        height: '100%',
    },
    countryCodeText: {
        fontSize: 15,
        fontWeight: '600',
    },
    divider: {
        width: 1,
        height: 22,
    },
    phoneInput: {
        flex: 1,
        height: '100%',
        paddingHorizontal: 14,
        fontSize: 15,
    },
    errorBox: {
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
    },
    errorText: {
        fontSize: 13,
        textAlign: 'center',
        fontWeight: '600',
    },
    messageBox: {
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
    },
    messageText: {
        fontSize: 13,
        textAlign: 'center',
        fontWeight: '600',
    },
    button: { marginTop: 4 },
    infoText: {
        fontSize: 13.5,
        lineHeight: 20,
        textAlign: 'center',
    },
    resendContainer: {
        flexDirection: 'row',
        justifyContent: 'center',
        marginTop: 8,
    },
    resendText: {
        fontWeight: '700',
        fontSize: 13.5,
    },
    mobileTrustNote: {
        borderRadius: 20,
        borderWidth: 1,
        padding: 14,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    trustBanner: {
        borderRadius: 14,
        padding: 12,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    trustBannerText: {
        flex: 1,
        fontSize: 13,
        lineHeight: 18,
    },
    modalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(15, 23, 42, 0.5)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    modalContent: {
        width: '85%',
        maxWidth: 400,
        borderRadius: 20,
        padding: 24,
        maxHeight: '80%',
        elevation: 5,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.2,
        shadowRadius: 20,
    },
    modalTitle: {
        fontSize: 20,
        fontWeight: 'bold',
        marginBottom: 16,
        textAlign: 'center',
    },
    countryItem: {
        paddingVertical: 15,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    countryItemText: {
        fontSize: 16,
    },
    closeModalButton: {
        marginTop: 16,
        padding: 14,
        borderRadius: 9999,
        alignItems: 'center',
    },
});
