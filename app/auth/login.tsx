import auth, { FirebaseAuthTypes } from '@react-native-firebase/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DeviceEventEmitter, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View, Modal, TouchableOpacity, FlatList, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChevronDown } from 'lucide-react-native';
import Button from '../../components/Button';
import Input from '../../components/Input';
import { API_URL } from '../../constants/api';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useKeyboardVisible } from '../../hooks/useKeyboardVisible';
import callNotificationBridge from '../../utils/callNotificationBridge';
import { authWeb } from '../../utils/firebaseWeb';
import { RecaptchaVerifier, signInWithPhoneNumber as signInWithPhoneNumberWeb } from 'firebase/auth';
export default function Login() {
    const { colors } = useTheme();
    const { login } = useAuth();
    const router = useRouter();
    const isKeyboardVisible = useKeyboardVisible();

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
    const lastFormattedPhoneRef = useRef('');
    const phoneRef = useRef(phone);
    phoneRef.current = phone;

    useEffect(() => {
        let interval: ReturnType<typeof setInterval>;
        if (timer > 0) {
            interval = setInterval(() => setTimer((prev) => prev - 1), 1000);
        }
        return () => clearInterval(interval);
    }, [timer]);

    const mapFirebaseAuthError = (e: any): string => {
        if (e?.code === 'auth/missing-client-identifier' || e?.message?.includes('missing-client-identifier') || e?.code === 'auth/missing-app-credential') {
            return 'Verification failed. Please ensure your internet connection is stable and try again.';
        }
        if (e?.code === 'auth/too-many-requests') {
            return 'Too many attempts. Please wait a few minutes and try again.';
        }
        if (e?.code === 'auth/invalid-phone-number') {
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
                callNotificationBridge.stopSmsUserConsent();
                router.replace({
                    pathname: '/onboarding',
                    params: { firebaseIdToken, phone: phoneRef.current.trim() }
                });
                return;
            }
            const errorMessage = data.details ? `${data.error}: ${data.details}` : (data.error || 'Login failed');
            throw new Error(errorMessage);
        }

        callNotificationBridge.stopSmsUserConsent();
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
            const isResend = lastFormattedPhoneRef.current === formattedPhone && verificationIdRef.current !== null;
            lastFormattedPhoneRef.current = formattedPhone;
            callNotificationBridge.startSmsUserConsent();
            try {
                auth()
                    .verifyPhoneNumber(formattedPhone, 60, isResend)
                    .on('state_changed', (snapshot) => {
                        if (snapshot.verificationId) {
                            verificationIdRef.current = snapshot.verificationId;
                        }
                        if (snapshot.state === auth.PhoneAuthState.CODE_SENT) {
                            setStep('otp');
                            setTimer(60);
                            setLoading(false);
                            setMessage('OTP sent! Waiting for automatic SMS detection...');
                        } else if (snapshot.state === auth.PhoneAuthState.AUTO_VERIFIED) {
                            if (snapshot.code) {
                                setOtp(snapshot.code);
                            }
                            setStep('otp');
                            setMessage('Phone verified automatically! Signing you in...');
                            (async () => {
                                if (isVerifyingRef.current) return;
                                isVerifyingRef.current = true;
                                try {
                                    const credInput = auth.PhoneAuthProvider.credential(
                                        (snapshot.verificationId ?? verificationIdRef.current ?? null) as any,
                                        (snapshot.code ?? null) as any
                                    );
                                    const userCredential = await auth().signInWithCredential(credInput);
                                    await exchangeFirebaseUserAndLogin(userCredential.user);
                                } catch (autoErr: any) {
                                    if (auth().currentUser) {
                                        try {
                                            await exchangeFirebaseUserAndLogin(auth().currentUser);
                                            return;
                                        } catch {}
                                    }
                                    setLoading(false);
                                    if (!verificationIdRef.current) {
                                        setError(mapFirebaseAuthError(autoErr));
                                    }
                                } finally {
                                    isVerifyingRef.current = false;
                                }
                            })();
                        } else if (snapshot.state === auth.PhoneAuthState.ERROR) {
                            setLoading(false);
                            setError(mapFirebaseAuthError(snapshot.error));
                        }
                    });
            } catch (e: any) {
                console.error('OTP Send Error:', e);
                setError(mapFirebaseAuthError(e));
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

    useEffect(() => {
        if (Platform.OS !== 'android') return;
        const sub = DeviceEventEmitter.addListener('FindMyThingSmsOtpReceived', (ev: any) => {
            const code = typeof ev?.code === 'string' ? ev.code.replace(/[^0-9]/g, '') : '';
            if (code.length === 6) {
                setOtp(code);
                setError('');
                setMessage('OTP detected! Verifying...');
                if (verificationIdRef.current) {
                    handleVerifyOtp(code);
                }
            }
        });
        return () => {
            sub.remove();
            callNotificationBridge.stopSmsUserConsent();
        };
    }, [handleVerifyOtp]);

    const formatTime = (seconds: number) => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={{ flex: 1 }}
                keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}
            >
                <ScrollView
                    contentContainerStyle={styles.scrollContent}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                >
                    {!isKeyboardVisible && (
                        <View style={styles.header}>
                            <Text style={[styles.title, { color: colors.primary }]}>FindMyThing</Text>
                            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                                {step === 'phone' ? 'Login with your phone number' : 'Verify your phone'}
                            </Text>
                        </View>
                    )}

                    <View style={[styles.form, !isKeyboardVisible && { marginTop: 0 }]}>
                        {!!error && (
                            <View style={[styles.errorBox, { backgroundColor: '#ff4d4f20', borderColor: '#ff4d4f' }]}>
                                <Text style={styles.errorText}>{error}</Text>
                            </View>
                        )}
                        {!!message && (
                            <View style={[styles.messageBox, { backgroundColor: '#4caf5020', borderColor: '#4caf50' }]}>
                                <Text style={styles.messageText}>{message}</Text>
                            </View>
                        )}
                        {Platform.OS === 'web' && <View nativeID="recaptcha-container" />}

                        {step === 'phone' ? (
                            <>
                                <View style={styles.phoneInputContainer}>
                                    <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>Phone Number</Text>
                                    <View style={[
                                        styles.phoneRow,
                                        { 
                                            backgroundColor: colors.surface,
                                            borderColor: error ? colors.error : (isPhoneFocused ? colors.primary : colors.border)
                                        }
                                    ]}>
                                        <TouchableOpacity 
                                            style={styles.countryPickerButton}
                                            onPress={() => setShowCountryPicker(true)}
                                        >
                                            <Text style={[styles.countryCodeText, { color: colors.text }]}>
                                                {selectedCountry.flag} {selectedCountry.country} ({selectedCountry.code})
                                            </Text>
                                            <ChevronDown size={16} color={colors.textSecondary} style={{ marginLeft: 6 }} />
                                        </TouchableOpacity>
                                        
                                        <View style={[styles.divider, { backgroundColor: colors.border }]} />
                                        
                                        <TextInput
                                            style={[styles.phoneInput, { color: colors.text }]}
                                            value={phone}
                                            onChangeText={(v) => { setPhone(v); setError(''); }}
                                            placeholder="Phone number"
                                            placeholderTextColor={colors.textSecondary}
                                            keyboardType="phone-pad"
                                            onFocus={() => setIsPhoneFocused(true)}
                                            onBlur={() => setIsPhoneFocused(false)}
                                        />
                                    </View>
                                </View>
                                <Button
                                    title="Send OTP"
                                    onPress={handleSendOtp}
                                    loading={loading}
                                    style={styles.button}
                                />
                            </>
                        ) : (
                            <>
                                <Text style={[styles.infoText, { color: colors.textSecondary }]}>
                                    Enter the 6-digit code sent to {phone}. If no alert appears, search &quot;Firebase&quot; or check Spam &amp; blocked / Archived in your Messages app.
                                </Text>
                                <Input
                                    label="OTP"
                                    value={otp}
                                    onChangeText={(v) => { setOtp(v.replace(/[^0-9]/g, '')); setError(''); }}
                                    placeholder="Enter 6-digit OTP"
                                    keyboardType="number-pad"
                                    textContentType="oneTimeCode"
                                    autoComplete="sms-otp"
                                    maxLength={6}
                                />
                                <Button
                                    title="Verify & Login"
                                    onPress={handleVerifyOtp}
                                    loading={loading}
                                    style={styles.button}
                                />
                                <View style={styles.resendContainer}>
                                    <Text style={{ color: colors.textSecondary }}>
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
                            style={[styles.closeModalButton, { backgroundColor: colors.border }]}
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
        justifyContent: 'center',
        padding: 24,
    },
    header: {
        alignItems: 'center',
        marginBottom: 40,
    },
    title: {
        fontSize: 36,
        fontWeight: 'bold',
        marginBottom: 8,
    },
    subtitle: {
        fontSize: 16,
    },
    form: {
        gap: 16,
        width: '100%',
        maxWidth: 480,
        alignSelf: 'center',
    },
    phoneInputContainer: {
        gap: 8,
    },
    inputLabel: {
        fontSize: 14,
        fontWeight: '500',
        marginLeft: 4,
    },
    phoneRow: {
        flexDirection: 'row',
        borderWidth: 1,
        borderRadius: 12,
        height: 56,
        alignItems: 'center',
        overflow: 'hidden',
    },
    countryPickerButton: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 16,
        height: '100%',
    },
    countryCodeText: {
        fontSize: 16,
        fontWeight: '500',
    },
    divider: {
        width: 1,
        height: 24,
    },
    phoneInput: {
        flex: 1,
        height: '100%',
        paddingHorizontal: 16,
        fontSize: 16,
    },
    errorBox: {
        borderWidth: 1,
        borderRadius: 10,
        padding: 12,
    },
    errorText: {
        color: '#ff4d4f',
        fontSize: 13,
        textAlign: 'center',
    },
    messageBox: {
        borderWidth: 1,
        borderRadius: 10,
        padding: 12,
    },
    messageText: {
        color: '#4caf50',
        fontSize: 13,
        textAlign: 'center',
    },
    button: { marginTop: 8 },
    infoText: {
        fontSize: 14,
        marginBottom: 8,
        textAlign: 'center',
    },
    resendContainer: {
        flexDirection: 'row',
        justifyContent: 'center',
        marginTop: 16,
    },
    resendText: {
        fontWeight: 'bold',
    },
    modalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    modalContent: {
        width: '85%',
        maxWidth: 400,
        borderRadius: 16,
        padding: 24,
        maxHeight: '80%',
        elevation: 5,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.25,
        shadowRadius: 4,
    },
    modalTitle: {
        fontSize: 20,
        fontWeight: 'bold',
        marginBottom: 16,
        textAlign: 'center',
    },
    countryItem: {
        paddingVertical: 16,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    countryItemText: {
        fontSize: 16,
    },
    closeModalButton: {
        marginTop: 16,
        padding: 14,
        borderRadius: 10,
        alignItems: 'center',
    },
});
