import React from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AlertTriangle, CheckCircle, PhoneMissed, X, XCircle } from 'lucide-react-native';
import { useTheme } from '../contexts/ThemeContext';

export type PostCallFeedbackMode = 'LEAD' | 'FOUNDER_TO_VICTIM' | 'VICTIM_ON_FOUNDER';

interface PostCallFeedbackModalProps {
    visible: boolean;
    mode?: PostCallFeedbackMode;
    otherName?: string;
    complaintName?: string;
    loading?: boolean;
    onSelectFeedback: (feedback: string) => void;
    onClose: () => void;
}

export default function PostCallFeedbackModal({
    visible,
    mode = 'LEAD',
    otherName,
    complaintName,
    loading = false,
    onSelectFeedback,
    onClose,
}: PostCallFeedbackModalProps) {
    const { colors } = useTheme();

    const itemSuffix = complaintName ? ` for "${complaintName}"` : '';
    const subtitleText =
        mode === 'FOUNDER_TO_VICTIM'
            ? `Call with ${otherName || 'the owner'} ended${itemSuffix}. Please confirm the outcome so the item status is tracked:`
            : mode === 'VICTIM_ON_FOUNDER'
                ? `${otherName || 'A founder'} called you${itemSuffix}. How did the call go?`
                : `How did your call with ${otherName || 'the founder'} go?`;

    return (
        <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
            <View style={styles.overlay}>
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={styles.header}>
                        <Text style={[styles.title, { color: colors.text }]}>
                            {mode === 'VICTIM_ON_FOUNDER' ? 'Rate Call & Founder' : 'Call Feedback'}
                        </Text>
                        <TouchableOpacity onPress={onClose} disabled={loading} style={{ padding: 4 }}>
                            <X size={20} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>
                    <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                        {subtitleText}
                    </Text>

                    {loading ? (
                        <ActivityIndicator size="small" color={colors.primary} style={{ marginVertical: 20 }} />
                    ) : mode === 'FOUNDER_TO_VICTIM' ? (
                        <View style={styles.options}>
                            <TouchableOpacity
                                style={[styles.optionBtn, { backgroundColor: '#10B98115', borderColor: '#10B981' }]}
                                onPress={() => onSelectFeedback('ITEM_OWNER_FOUND')}
                            >
                                <CheckCircle size={20} color="#10B981" />
                                <Text style={[styles.optionText, { color: colors.text }]}>
                                    Item Owner Found
                                </Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={[styles.optionBtn, { backgroundColor: '#EF444415', borderColor: '#EF4444' }]}
                                onPress={() => onSelectFeedback('NOT_AN_OWNER')}
                            >
                                <XCircle size={20} color="#EF4444" />
                                <Text style={[styles.optionText, { color: colors.text }]}>
                                    Not an Owner
                                </Text>
                            </TouchableOpacity>
                        </View>
                    ) : mode === 'VICTIM_ON_FOUNDER' ? (
                        <View style={styles.options}>
                            <TouchableOpacity
                                style={[styles.optionBtn, { backgroundColor: '#10B98115', borderColor: '#10B981' }]}
                                onPress={() => onSelectFeedback('CONFIRMED_HELPFUL')}
                            >
                                <CheckCircle size={20} color="#10B981" />
                                <Text style={[styles.optionText, { color: colors.text }]}>
                                    Owner Confirmed / Helpful Founder
                                </Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={[styles.optionBtn, { backgroundColor: '#F59E0B15', borderColor: '#F59E0B' }]}
                                onPress={() => onSelectFeedback('NOT_MY_ITEM')}
                            >
                                <XCircle size={20} color="#F59E0B" />
                                <Text style={[styles.optionText, { color: colors.text }]}>
                                    Wrong Item / Not Mine
                                </Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={[styles.optionBtn, { backgroundColor: '#EF444415', borderColor: '#EF4444' }]}
                                onPress={() => onSelectFeedback('SUSPICIOUS')}
                            >
                                <AlertTriangle size={20} color="#EF4444" />
                                <Text style={[styles.optionText, { color: colors.text }]}>
                                    Report Suspicious / Unhelpful Caller
                                </Text>
                            </TouchableOpacity>
                        </View>
                    ) : (
                        <View style={styles.options}>
                            <TouchableOpacity
                                style={[styles.optionBtn, { backgroundColor: '#10B98115', borderColor: '#10B981' }]}
                                onPress={() => onSelectFeedback('Person ready to return the item')}
                            >
                                <CheckCircle size={20} color="#10B981" />
                                <Text style={[styles.optionText, { color: colors.text }]}>
                                    Person ready to return the item
                                </Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={[styles.optionBtn, { backgroundColor: '#F59E0B15', borderColor: '#F59E0B' }]}
                                onPress={() => onSelectFeedback("Person doesn't attend the call")}
                            >
                                <PhoneMissed size={20} color="#F59E0B" />
                                <Text style={[styles.optionText, { color: colors.text }]}>
                                    Person doesn't attend the call
                                </Text>
                            </TouchableOpacity>
                        </View>
                    )}

                    <TouchableOpacity onPress={onClose} disabled={loading} style={styles.skipBtn}>
                        <Text style={{ color: colors.textSecondary, fontSize: 13 }}>Dismiss</Text>
                    </TouchableOpacity>
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.55)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 20,
    },
    card: {
        width: '100%',
        maxWidth: 420,
        borderRadius: 18,
        padding: 20,
        borderWidth: 1,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 8,
    },
    title: {
        fontSize: 18,
        fontWeight: 'bold',
    },
    subtitle: {
        fontSize: 14,
        lineHeight: 20,
        marginBottom: 16,
    },
    options: {
        gap: 12,
    },
    optionBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        padding: 14,
        borderRadius: 12,
        borderWidth: 1,
    },
    optionText: {
        fontSize: 15,
        fontWeight: '600',
        flex: 1,
    },
    skipBtn: {
        alignItems: 'center',
        marginTop: 14,
        paddingVertical: 6,
    },
});
