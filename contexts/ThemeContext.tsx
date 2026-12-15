import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useContext, useEffect, useState } from 'react';

type Theme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'findmything_theme';

interface ThemeContextType {
    theme: Theme;
    toggleTheme: () => void;
    setTheme: (next: Theme) => void;
    colors: {
        background: string;
        surface: string;
        surfaceLow: string;
        surfaceContainer: string;
        surfaceContainerHigh: string;
        surfaceVariant: string;
        primary: string;
        primaryContainer: string;
        secondary: string;
        secondaryContainer: string;
        secondaryText: string;
        bounty: string;
        bountyContainer: string;
        bountyText: string;
        error: string;
        errorContainer: string;
        errorText: string;
        text: string;
        textSecondary: string;
        placeholder: string;
        border: string;
        inputBorder: string;
        card: string;
        success: string;
        warning: string;
        headerBackground: string;
        headerText: string;
    };
}

const lightColors = {
    background: '#F3F6FA',
    surface: '#FFFFFF',
    surfaceLow: '#F8FAFC',
    surfaceContainer: '#EEF2F6',
    surfaceContainerHigh: '#E2E8F0',
    surfaceVariant: '#EFF6FF',
    primary: '#2563EB',
    primaryContainer: '#1D4ED8',
    secondary: '#047857',
    secondaryContainer: '#D1FAE5',
    secondaryText: '#065F46',
    bounty: '#B45309',
    bountyContainer: '#FEF3C7',
    bountyText: '#78350F',
    error: '#DC2626',
    errorContainer: '#FEE2E2',
    errorText: '#991B1B',
    text: '#0F172A',
    textSecondary: '#475569',
    placeholder: '#64748B',
    border: '#E2E8F0',
    inputBorder: '#CBD5E1',
    card: '#FFFFFF',
    success: '#047857',
    warning: '#B45309',
    headerBackground: '#F3F6FA',
    headerText: '#0F172A',
};

const darkColors = {
    background: '#0B1120',
    surface: '#162032',
    surfaceLow: '#1E293B',
    surfaceContainer: '#1E293B',
    surfaceContainerHigh: '#334155',
    surfaceVariant: '#1E3A5F',
    primary: '#60A5FA',
    primaryContainer: '#3B82F6',
    secondary: '#34D399',
    secondaryContainer: '#064E3B',
    secondaryText: '#A7F3D0',
    bounty: '#FBBF24',
    bountyContainer: '#451A03',
    bountyText: '#FDE68A',
    error: '#F87171',
    errorContainer: '#450A0A',
    errorText: '#FECACA',
    text: '#F8FAFC',
    textSecondary: '#94A3B8',
    placeholder: '#64748B',
    border: '#334155',
    inputBorder: '#475569',
    card: '#162032',
    success: '#34D399',
    warning: '#FBBF24',
    headerBackground: '#0B1120',
    headerText: '#F8FAFC',
};

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
    // Always default to White / Light theme as designed in Stitch
    const [theme, setThemeState] = useState<Theme>('light');

    useEffect(() => {
        AsyncStorage.getItem(THEME_STORAGE_KEY)
            .then((saved) => {
                if (saved === 'light' || saved === 'dark') {
                    setThemeState(saved);
                }
            })
            .catch(() => {});
    }, []);

    const setTheme = (next: Theme) => {
        setThemeState(next);
        AsyncStorage.setItem(THEME_STORAGE_KEY, next).catch(() => {});
    };

    const toggleTheme = () => {
        setThemeState((prev) => {
            const next = prev === 'light' ? 'dark' : 'light';
            AsyncStorage.setItem(THEME_STORAGE_KEY, next).catch(() => {});
            return next;
        });
    };

    const colors = theme === 'light' ? lightColors : darkColors;

    return (
        <ThemeContext.Provider value={{ theme, toggleTheme, setTheme, colors }}>
            {children}
        </ThemeContext.Provider>
    );
}

export function useTheme() {
    const context = useContext(ThemeContext);
    if (!context) {
        throw new Error('useTheme must be used within ThemeProvider');
    }
    return context;
}
