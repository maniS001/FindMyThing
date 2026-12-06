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

    // Protected Route Logic
    useEffect(() => {
        if (isLoading) return;

        const PUBLIC_ROUTES = ['delete-account', 'privacy', 'terms', 'about', 'manual'];
        const inAuthGroup = segments[0] === 'auth' || segments[0] === 'onboarding';
        const inPublicRoute = PUBLIC_ROUTES.includes(String(segments[0] || ''));

        if (!user && !inAuthGroup && !inPublicRoute) {
            // Redirect to login if not authenticated and not on an auth or public info route
            router.replace('/auth/login');
        } else if (user && inAuthGroup) {
            // If user logged in after opening a community invite link, resume that join flow
            AsyncStorage.getItem('pendingJoinCommunityId').then((pendingId) => {
                if (pendingId) {
                    AsyncStorage.removeItem('pendingJoinCommunityId');
                    router.replace(`/join/${pendingId}` as any);
                } else {
                    router.replace('/');
                }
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
