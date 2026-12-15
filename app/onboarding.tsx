import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View, ScrollView, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, Compass, ShieldCheck } from 'lucide-react-native';
import Button from '../components/Button';
import Input from '../components/Input';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';

export default function Onboarding() {
    const { colors } = useTheme();
    const router = useRouter();
    const { login } = useAuth();
    const params = useLocalSearchParams();
    
    // We expect these to be passed from the login screen
    const firebaseIdToken = params.firebaseIdToken as string;
    const phone = params.phone as string;

    const [name, setName] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [step, setStep] = useState(1); // 1 = Name, 2 = Permissions

    const handleNext = () => {
        if (!name.trim()) {
            setError('Please enter your name to continue.');
            return;
        }
        setError('');
        setStep(2);
    };

    const handleRequestPermissionsAndSubmit = async () => {
        setLoading(true);
        setError('');
        try {
            // Request Location Permission
            let locationName = '';
            let latitude = 0;
            let longitude = 0;
            const { status: locationStatus } = await Location.requestForegroundPermissionsAsync();
            if (locationStatus === 'granted') {
                const locationData = await Location.getCurrentPositionAsync({});
                latitude = locationData.coords.latitude;
                longitude = locationData.coords.longitude;
                
                // Get city name roughly using reverse geocoding
                const geocode = await Location.reverseGeocodeAsync({ latitude, longitude });
                if (geocode.length > 0) {
                    locationName = geocode[0].city || geocode[0].region || geocode[0].country || 'Unknown';
                }
            }

            // Request Camera Permission
            await ImagePicker.requestCameraPermissionsAsync();
            await ImagePicker.requestMediaLibraryPermissionsAsync();

            const pushToken = await AsyncStorage.getItem('expoPushToken');

            // Finalize registration
            const response = await fetch(`${API_URL}/auth/phone-login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ 
                    firebaseIdToken, 
                    name: name.trim(),
                    pushToken,
                    location: locationName || undefined,
                    latitude: latitude || undefined,
                    longitude: longitude || undefined
                }),
            });

            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Registration failed');

            // Success, log the user in!
            await login(data.token, data.user);
        } catch (e: any) {
            console.error('Registration error:', e);
            setError(e.message || 'Something went wrong.');
        } finally {
            setLoading(false);
        }
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
            <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
                <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
                    <View style={styles.topHeader}>
                        <TouchableOpacity
                            style={[styles.circleBackBtn, { backgroundColor: colors.surface }]}
                            onPress={() => (router.canGoBack() ? router.back() : router.replace('/auth/login'))}
                        >
                            <ArrowLeft size={20} color={colors.text} />
                        </TouchableOpacity>
                        <View style={styles.brandRow}>
                            <View style={[styles.brandCircle, { backgroundColor: colors.primary }]}>
                                <Compass size={17} color="#FFFFFF" />
                            </View>
                            <Text style={[styles.brandText, { color: colors.text }]}>FindMyThing</Text>
                        </View>
                        <View style={{ width: 40 }} />
                    </View>

                    <View style={styles.centerWrap}>
                        <View style={styles.header}>
                            <Text style={[styles.title, { color: colors.text }]}>
                                {step === 1 ? 'Join your network' : 'Enable nearby alerts'}
                            </Text>
                            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                                {step === 1
                                    ? 'Tell neighbors your name to post lost or found reports safely.'
                                    : 'Location and camera permissions help spot nearby items and share clear photos.'}
                            </Text>
                        </View>

                        <View style={[styles.formCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            {!!error && (
                                <View style={[styles.errorBox, { backgroundColor: colors.errorContainer, borderColor: colors.error }]}>
                                    <Text style={[styles.errorText, { color: colors.errorText }]}>{error}</Text>
                                </View>
                            )}

                            {step === 1 && (
                                <>
                                    <Input
                                        label="Full Name"
                                        value={name}
                                        onChangeText={(v) => { setName(v); setError(''); }}
                                        placeholder="Enter your name"
                                        autoCapitalize="words"
                                    />
                                    <Button title="Create Account" onPress={handleNext} style={styles.button} />
                                </>
                            )}

                            {step === 2 && (
                                <>
                                    <View style={[styles.permBox, { backgroundColor: colors.surfaceVariant }]}>
                                        <ShieldCheck size={20} color={colors.primary} />
                                        <Text style={[styles.infoText, { color: colors.text }]}>
                                            FindMyThing uses your location to show nearby reports and your camera to attach item photos.
                                        </Text>
                                    </View>
                                    <Button
                                        title="Grant Permissions & Finish"
                                        onPress={handleRequestPermissionsAndSubmit}
                                        loading={loading}
                                        style={styles.button}
                                    />
                                    <Button
                                        title="Skip for now"
                                        onPress={handleRequestPermissionsAndSubmit}
                                        loading={loading}
                                        variant="outline"
                                        style={styles.buttonSecondary}
                                    />
                                </>
                            )}
                        </View>
                    </View>
                </ScrollView>
            </KeyboardAvoidingView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    scrollContent: {
        flexGrow: 1,
        padding: 16,
    },
    topHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
        maxWidth: 520,
        alignSelf: 'center',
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
        width: 32,
        height: 32,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
    },
    brandText: {
        fontSize: 19,
        fontWeight: '700',
    },
    centerWrap: {
        flex: 1,
        justifyContent: 'center',
        width: '100%',
        maxWidth: 440,
        alignSelf: 'center',
        gap: 20,
    },
    header: {
        gap: 6,
    },
    title: {
        fontSize: 28,
        fontWeight: '700',
        letterSpacing: -0.4,
    },
    subtitle: {
        fontSize: 14,
        lineHeight: 20,
    },
    formCard: {
        gap: 14,
        borderRadius: 24,
        borderWidth: 1,
        padding: 22,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.07,
        shadowRadius: 28,
        elevation: 3,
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
    permBox: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        borderRadius: 14,
        padding: 14,
    },
    button: { marginTop: 4 },
    buttonSecondary: { marginTop: 4 },
    infoText: {
        flex: 1,
        fontSize: 13.5,
        lineHeight: 20,
    },
});
