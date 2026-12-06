import { useRouter } from 'expo-router';
import { ArrowLeft, CheckCircle2, Clock, ShieldAlert, Trash2 } from 'lucide-react-native';
import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';

export default function DeleteAccountGuideScreen() {
    const router = useRouter();
    const { colors } = useTheme();
    const { user } = useAuth();

    const handleBack = () => {
        if (router.canGoBack()) {
            router.back();
        } else {
            router.replace(user ? '/' : '/auth/login');
        }
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['top', 'left', 'right']}>
            <View style={[styles.header, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
                <TouchableOpacity onPress={handleBack} style={styles.backButton}>
                    <ArrowLeft size={24} color={colors.text} />
                </TouchableOpacity>
                <Text style={[styles.title, { color: colors.text }]}>Account & Data Deletion</Text>
                <View style={{ width: 32 }} />
            </View>

            <ScrollView contentContainerStyle={styles.content}>
                <View style={[styles.heroCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={[styles.iconCircle, { backgroundColor: 'rgba(239, 68, 68, 0.12)' }]}>
                        <Trash2 size={26} color="#EF4444" />
                    </View>
                    <Text style={[styles.heroTitle, { color: colors.text }]}>FindMyThing Account Deletion</Text>
                    <Text style={[styles.heroSubtitle, { color: colors.textSecondary }]}>
                        You can permanently delete your FindMyThing account and associated personal data at any time.
                    </Text>
                </View>

                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={styles.cardHeader}>
                        <CheckCircle2 size={20} color={colors.primary} />
                        <Text style={[styles.cardTitle, { color: colors.text }]}>Steps to Delete Your Account</Text>
                    </View>
                    <Text style={[styles.stepText, { color: colors.textSecondary }]}>
                        1. Open the <Text style={{ fontWeight: '700', color: colors.text }}>FindMyThing</Text> app or visit{' '}
                        <Text style={{ fontWeight: '700', color: colors.text }}>findmything.in</Text> and sign in with your phone number.
                    </Text>
                    <Text style={[styles.stepText, { color: colors.textSecondary }]}>
                        2. Tap the menu icon (☰) in the top bar and select{' '}
                        <Text style={{ fontWeight: '700', color: colors.text }}>Settings</Text>.
                    </Text>
                    <Text style={[styles.stepText, { color: colors.textSecondary }]}>
                        3. Scroll to <Text style={{ fontWeight: '700', color: colors.text }}>Account Security</Text> and tap{' '}
                        <Text style={{ fontWeight: '700', color: '#EF4444' }}>Delete Account</Text>.
                    </Text>
                    <Text style={[styles.stepText, { color: colors.textSecondary }]}>
                        4. Confirm <Text style={{ fontWeight: '700', color: colors.text }}>Delete</Text> in the confirmation dialog. Your account will be erased immediately and you will be signed out.
                    </Text>

                    <TouchableOpacity
                        style={[styles.ctaButton, { backgroundColor: user ? '#EF4444' : colors.primary }]}
                        onPress={() => router.push((user ? '/settings' : '/auth/login') as any)}
                        activeOpacity={0.8}
                    >
                        <Text style={styles.ctaText}>
                            {user ? 'Open Settings to Delete Account' : 'Sign In to Delete Account'}
                        </Text>
                    </TouchableOpacity>
                </View>

                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={styles.cardHeader}>
                        <ShieldAlert size={20} color="#EF4444" />
                        <Text style={[styles.cardTitle, { color: colors.text }]}>Data Deleted Immediately</Text>
                    </View>
                    <Text style={[styles.paragraph, { color: colors.textSecondary }]}>
                        When you confirm account deletion in FindMyThing, all of the following records are permanently removed from our active database:
                    </Text>
                    <Text style={[styles.bullet, { color: colors.textSecondary }]}>• Profile information (name, phone number, saved location, and push notification tokens)</Text>
                    <Text style={[styles.bullet, { color: colors.textSecondary }]}>• Lost item complaints and found item reports you submitted</Text>
                    <Text style={[styles.bullet, { color: colors.textSecondary }]}>• Uploaded item photos and verification security questions/answers</Text>
                    <Text style={[styles.bullet, { color: colors.textSecondary }]}>• In-app chat conversations, messages, call history, and notifications</Text>
                    <Text style={[styles.bullet, { color: colors.textSecondary }]}>• Community memberships, communities created by you, and organization admin records</Text>
                </View>

                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={styles.cardHeader}>
                        <Clock size={20} color={colors.primary} />
                        <Text style={[styles.cardTitle, { color: colors.text }]}>Retained Data & Retention Period</Text>
                    </View>
                    <Text style={[styles.paragraph, { color: colors.textSecondary }]}>
                        • <Text style={{ fontWeight: '700', color: colors.text }}>Personal & account data: </Text>
                        Deleted immediately upon confirmation (0 days retained in active databases).
                    </Text>
                    <Text style={[styles.paragraph, { color: colors.textSecondary }]}>
                        • <Text style={{ fontWeight: '700', color: colors.text }}>Infrastructure & security logs: </Text>
                        Standard transient server diagnostic logs are automatically purged within up to 30 days and cannot be used to restore a deleted profile.
                    </Text>
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: 1,
    },
    backButton: { padding: 6 },
    title: { fontSize: 18, fontWeight: '700' },
    content: { padding: 16, paddingBottom: 36, gap: 16 },
    heroCard: {
        padding: 20,
        borderRadius: 14,
        borderWidth: 1,
        alignItems: 'center',
        gap: 8,
    },
    iconCircle: {
        width: 52,
        height: 52,
        borderRadius: 26,
        alignItems: 'center',
        justifyContent: 'center',
    },
    heroTitle: { fontSize: 20, fontWeight: '800', textAlign: 'center' },
    heroSubtitle: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
    card: { padding: 18, borderRadius: 14, borderWidth: 1, gap: 10 },
    cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 },
    cardTitle: { fontSize: 16, fontWeight: '700', flex: 1 },
    stepText: { fontSize: 14, lineHeight: 21 },
    paragraph: { fontSize: 14, lineHeight: 21 },
    bullet: { fontSize: 13.5, lineHeight: 20, paddingLeft: 4 },
    ctaButton: {
        marginTop: 8,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 10,
        alignItems: 'center',
    },
    ctaText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
});
