import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Sparkles, Volume2, X } from 'lucide-react-native';
import { AD_CONFIG } from '../constants/ads';
import { useTheme } from '../contexts/ThemeContext';
import { preloadInterstitialAd, showInterstitialAd } from '../utils/adMobService';

interface ComplaintAdModalProps {
    visible: boolean;
    submitting?: boolean;
    subtitle?: string;
    onAdCompleted: () => void;
    onCancel?: () => void;
}

export default function ComplaintAdModal({
    visible,
    submitting = false,
    subtitle = 'Your complaint will be filed and nearby users alerted right after this short sponsored message.',
    onAdCompleted,
    onCancel,
}: ComplaintAdModalProps) {
    const { colors } = useTheme();
    const totalSeconds = AD_CONFIG.durationSeconds;
    const [secondsLeft, setSecondsLeft] = useState(totalSeconds);
    const [loadingAdMob, setLoadingAdMob] = useState(false);
    const completedRef = useRef(false);
    const onAdCompletedRef = useRef(onAdCompleted);
    onAdCompletedRef.current = onAdCompleted;

    useEffect(() => {
        if (Platform.OS !== 'web') {
            preloadInterstitialAd();
        }
    }, []);

    useEffect(() => {
        if (!visible) {
            completedRef.current = false;
            setLoadingAdMob(false);
            setSecondsLeft(totalSeconds);
            return;
        }

        if (!AD_CONFIG.enabled) {
            if (!completedRef.current) {
                completedRef.current = true;
                onAdCompletedRef.current();
            }
            return;
        }

        let cancelled = false;
        let interval: ReturnType<typeof setInterval> | null = null;
        completedRef.current = false;
        setSecondsLeft(totalSeconds);

        const startFallbackCountdown = () => {
            if (cancelled) return;
            setLoadingAdMob(false);
            interval = setInterval(() => {
                setSecondsLeft((prev) => {
                    if (prev <= 1) {
                        if (interval) clearInterval(interval);
                        if (!completedRef.current && !cancelled) {
                            completedRef.current = true;
                            setTimeout(() => onAdCompletedRef.current(), 150);
                        }
                        return 0;
                    }
                    return prev - 1;
                });
            }, 1000);
        };

        if (Platform.OS !== 'web' && AD_CONFIG.admobInterstitialUnitId) {
            setLoadingAdMob(true);
            showInterstitialAd(1800)
                .then((result) => {
                    if (cancelled) return;
                    if (result === 'closed') {
                        setLoadingAdMob(false);
                        setSecondsLeft(0);
                        if (!completedRef.current) {
                            completedRef.current = true;
                            onAdCompletedRef.current();
                        }
                    } else {
                        startFallbackCountdown();
                    }
                })
                .catch(() => {
                    startFallbackCountdown();
                });
        } else {
            startFallbackCountdown();
        }

        return () => {
            cancelled = true;
            if (interval) clearInterval(interval);
        };
    }, [visible, totalSeconds]);

    if (!visible || !AD_CONFIG.enabled) return null;

    if (loadingAdMob) {
        return (
            <Modal visible transparent animationType="fade">
                <View style={styles.overlay}>
                    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, alignItems: 'center', paddingVertical: 28 }]}>
                        <ActivityIndicator size="large" color={colors.primary} />
                        <Text style={[styles.subText, { color: colors.textSecondary, marginTop: 10 }]}>
                            Loading sponsored ad...
                        </Text>
                    </View>
                </View>
            </Modal>
        );
    }

    const progressPct = Math.min(100, Math.round(((totalSeconds - secondsLeft) / totalSeconds) * 100));

    return (
        <Modal
            visible={visible}
            transparent
            animationType="fade"
            onRequestClose={() => {
                if (!submitting && secondsLeft === 0 && onCancel) {
                    onCancel();
                }
            }}
        >
            <View style={styles.overlay}>
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={styles.topRow}>
                        <View style={styles.adPill}>
                            <Text style={styles.adPillText}>SPONSORED AD</Text>
                        </View>
                        {secondsLeft > 0 ? (
                            <Text style={[styles.countdownText, { color: colors.textSecondary }]}>
                                Closes in {secondsLeft}s
                            </Text>
                        ) : (
                            <Text style={[styles.countdownText, { color: '#10B981' }]}>
                                Reward Ready ✓
                            </Text>
                        )}
                        {onCancel && !submitting && (
                            <TouchableOpacity onPress={onCancel} style={styles.closeBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                <X size={18} color={colors.textSecondary} />
                            </TouchableOpacity>
                        )}
                    </View>

                    <View style={[styles.bannerBox, { backgroundColor: '#1E3A8A' }]}>
                        <View style={styles.bannerIconCircle}>
                            <Sparkles size={28} color="#FDE68A" />
                        </View>
                        <Text style={styles.bannerTitle}>FindMyThing Community Care</Text>
                        <Text style={styles.bannerDesc}>
                            Free lost &amp; found recovery alerts are supported by brief sponsored ads before filing complaints.
                        </Text>
                        <View style={styles.audioBadge}>
                            <Volume2 size={13} color="#BFDBFE" />
                            <Text style={styles.audioBadgeText}>Sponsored Preview</Text>
                        </View>
                    </View>

                    <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
                        <View style={[styles.progressFill, { width: `${progressPct}%`, backgroundColor: colors.primary }]} />
                    </View>

                    <Text style={[styles.subText, { color: colors.textSecondary }]}>
                        {submitting
                            ? 'Filing your complaint now...'
                            : secondsLeft > 0
                                ? subtitle
                                : 'Ad finished! Submitting your complaint...'}
                    </Text>

                    {(submitting || secondsLeft === 0) && (
                        <View style={styles.loadingRow}>
                            <ActivityIndicator size="small" color={colors.primary} />
                            <Text style={[styles.loadingLabel, { color: colors.primary }]}>
                                Completing your complaint...
                            </Text>
                        </View>
                    )}
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(15, 23, 42, 0.88)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 20,
    },
    card: {
        width: '100%',
        maxWidth: 400,
        borderRadius: 20,
        borderWidth: 1,
        padding: 18,
        gap: 14,
    },
    topRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    adPill: {
        backgroundColor: '#F59E0B22',
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: '#F59E0B55',
    },
    adPillText: {
        color: '#D97706',
        fontSize: 11,
        fontWeight: '800',
        letterSpacing: 0.5,
    },
    countdownText: {
        flex: 1,
        textAlign: 'right',
        fontSize: 12,
        fontWeight: '700',
    },
    closeBtn: {
        padding: 4,
    },
    bannerBox: {
        borderRadius: 16,
        padding: 20,
        alignItems: 'center',
        gap: 10,
    },
    bannerIconCircle: {
        width: 56,
        height: 56,
        borderRadius: 28,
        backgroundColor: 'rgba(255,255,255,0.14)',
        alignItems: 'center',
        justifyContent: 'center',
    },
    bannerTitle: {
        color: '#FFFFFF',
        fontSize: 18,
        fontWeight: '800',
        textAlign: 'center',
    },
    bannerDesc: {
        color: 'rgba(255,255,255,0.85)',
        fontSize: 13,
        textAlign: 'center',
        lineHeight: 19,
    },
    audioBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        backgroundColor: 'rgba(255,255,255,0.12)',
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        marginTop: 4,
    },
    audioBadgeText: {
        color: '#DBEAFE',
        fontSize: 11,
        fontWeight: '600',
    },
    progressTrack: {
        height: 6,
        borderRadius: 3,
        overflow: 'hidden',
    },
    progressFill: {
        height: '100%',
        borderRadius: 3,
    },
    subText: {
        fontSize: 13,
        textAlign: 'center',
        lineHeight: 18,
    },
    loadingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
    },
    loadingLabel: {
        fontSize: 13,
        fontWeight: '700',
    },
});
