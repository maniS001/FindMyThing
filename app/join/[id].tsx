import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { API_URL } from '../../constants/api';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';

export default function JoinCommunityScreen() {
    const { id } = useLocalSearchParams();
    const communityId = Array.isArray(id) ? id[0] : id;
    const router = useRouter();
    const { token, isLoading: authLoading } = useAuth();
    const { colors } = useTheme();
    const [statusText, setStatusText] = useState('Joining community...');
    const [error, setError] = useState<string | null>(null);
    const startedRef = useRef(false);

    useEffect(() => {
        if (authLoading) return;
        if (!communityId) {
            setError('Invalid community invite link.');
            return;
        }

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
    }, [authLoading, communityId, token, router]);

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
