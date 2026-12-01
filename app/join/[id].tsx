import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { API_URL, APP_WEB_URL } from '../../constants/api';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';

export default function JoinCommunityScreen() {
    const { id, web } = useLocalSearchParams();
    const communityId = Array.isArray(id) ? id[0] : id;
    const stayOnWeb = (Array.isArray(web) ? web[0] : web) === '1';
    const router = useRouter();
    const { token, isLoading: authLoading } = useAuth();
    const { colors } = useTheme();
    const [statusText, setStatusText] = useState('Joining community...');
    const [error, setError] = useState<string | null>(null);
    const startedRef = useRef(false);
    const appRedirectedRef = useRef(false);

    useEffect(() => {
        if (!communityId) {
            setError('Invalid community invite link.');
            return;
        }

        // If clicked on Android web browser (e.g. Chrome/WhatsApp), bounce to installed FindMyThing mobile app first,
        // automatically falling back to ?web=1 in browser only if the app is not installed.
        if (Platform.OS === 'web' && !stayOnWeb && typeof window !== 'undefined' && !appRedirectedRef.current) {
            const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
            if (/android/i.test(ua)) {
                appRedirectedRef.current = true;
                const cleanId = encodeURIComponent(String(communityId));
                const fallbackUrl = `${APP_WEB_URL}/join/${cleanId}?web=1`;
                const intentUrl = `intent://join/${cleanId}#Intent;scheme=findmything;package=com.manikandan.findmything;S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};end`;
                setStatusText('Opening in FindMyThing app...');
                window.location.replace(intentUrl);
                return;
            }
        }

        if (authLoading) return;

        if (!token) {
            AsyncStorage.setItem('pendingJoinCommunityId', String(communityId))
                .catch(() => {})
                .finally(() => {
                    router.replace('/auth/login');
                });
            return;
        }

        if (startedRef.current) return;
        startedRef.current = true;

        const acceptInvite = async () => {
            try {
                setStatusText('Adding you to the community...');
                const res = await fetch(`${API_URL}/communities/${communityId}/join-invite`, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}` },
                });
                const data = await res.json();
                if (!res.ok) {
                    throw new Error(data?.error || 'Failed to join community.');
                }

                await AsyncStorage.removeItem('pendingJoinCommunityId').catch(() => {});
                router.replace({
                    pathname: '/account/community/[id]',
                    params: {
                        id: String(communityId),
                        ...(data.joined ? { joined: '1' } : {}),
                    },
                });
            } catch (e: any) {
                setError(e?.message || 'Failed to join community.');
            }
        };

        acceptInvite();
    }, [authLoading, communityId, stayOnWeb, token, router]);

    if (error) {
        return (
            <View style={[styles.container, { backgroundColor: colors.background, justifyContent: 'center', alignItems: 'center', padding: 24 }]}>
                <Text style={{ color: colors.error, fontSize: 16, marginBottom: 16, textAlign: 'center' }}>{error}</Text>
                <TouchableOpacity onPress={() => router.replace('/')} style={[styles.btn, { backgroundColor: colors.primary }]}>
                    <Text style={{ color: 'white', fontWeight: 'bold', textAlign: 'center' }}>Go Home</Text>
                </TouchableOpacity>
            </View>
        );
    }

    return (
        <View style={[styles.container, { backgroundColor: colors.background, justifyContent: 'center', alignItems: 'center', padding: 24 }]}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={{ color: colors.text, marginTop: 16, textAlign: 'center', fontSize: 15 }}>
                {statusText}
            </Text>
            {Platform.OS === 'web' && communityId ? (
                <TouchableOpacity
                    onPress={() => Linking.openURL(`findmything://join/${encodeURIComponent(String(communityId))}`).catch(() => {})}
                    style={[styles.btn, { backgroundColor: colors.primary, marginTop: 24, maxWidth: 280 }]}
                >
                    <Text style={{ color: 'white', fontWeight: 'bold', textAlign: 'center' }}>Open in FindMyThing App</Text>
                </TouchableOpacity>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    btn: {
        paddingVertical: 14,
        paddingHorizontal: 24,
        borderRadius: 12,
        width: '100%',
    },
});
