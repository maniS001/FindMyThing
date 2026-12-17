import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import { useRouter, useSegments } from 'expo-router';
import React, { createContext, useContext, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { API_URL } from '../constants/api';
import callNotificationBridge from '../utils/callNotificationBridge';

interface User {
    id: string;
    name: string;
    email?: string;
    phone?: string;
    publicId?: string | null;
    showNameToOthers?: boolean;
    latitude?: number | null;
    longitude?: number | null;
}

interface AuthContextType {
    user: User | null;
    token: string | null;
    isLoading: boolean;
    login: (token: string, user: User) => Promise<void>;
    updateUser: (partial: Partial<User>) => Promise<void>;
    logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [token, setToken] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const router = useRouter();
    const segments = useSegments();

    useEffect(() => {
        loadStorageData();
    }, []);

    const loadStorageData = async () => {
        try {
            const storedToken = await AsyncStorage.getItem('token');
            const storedUser = await AsyncStorage.getItem('user');

            if (storedToken && storedUser) {
                setToken(storedToken);
                setUser(JSON.parse(storedUser));

                // Optional: Verify token with backend
                // verifyToken(storedToken);
            }
        } catch (error) {
            console.error('Failed to load auth data', error);
        } finally {
            setIsLoading(false);
        }
    };

    const login = async (newToken: string, newUser: User) => {
        setToken(newToken);
        setUser(newUser);
        await AsyncStorage.setItem('token', newToken);
        await AsyncStorage.setItem('user', JSON.stringify(newUser));
    };

    const updateUser = async (partial: Partial<User>) => {
        setUser((prev) => {
            if (!prev) return prev;
            const merged = { ...prev, ...partial };
            AsyncStorage.setItem('user', JSON.stringify(merged)).catch(() => {});
            return merged;
        });
    };

    const logout = async () => {
        setToken(null);
        setUser(null);
        await AsyncStorage.removeItem('token');
        await AsyncStorage.removeItem('user');
        if (Platform.OS !== 'web') {
            callNotificationBridge.clearAuthContext();
            try { await auth().signOut(); } catch {}
        }
    };

    // Auth-redirect logic: allow guests to browse the app freely; redirect back to target page right after logging in
    useEffect(() => {
        if (isLoading) return;

        const inAuthGroup = segments[0] === 'auth' || segments[0] === 'onboarding';

        if (user && inAuthGroup) {
            AsyncStorage.getItem('pendingJoinCommunityId').then(async (pendingId) => {
                if (pendingId) {
                    await AsyncStorage.removeItem('pendingJoinCommunityId').catch(() => {});
                    router.replace(`/join/${pendingId}` as any);
                    return;
                }
                const postRedirect = await AsyncStorage.getItem('pendingPostLoginRedirect').catch(() => null);
                if (postRedirect) {
                    await AsyncStorage.removeItem('pendingPostLoginRedirect').catch(() => {});
                    router.replace(postRedirect as any);
                    return;
                }
                router.replace('/');
            }).catch(() => {
                router.replace('/');
            });
        }
    }, [user, segments, isLoading]);

    return (
        <AuthContext.Provider value={{ user, token, isLoading, login, updateUser, logout }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
}
