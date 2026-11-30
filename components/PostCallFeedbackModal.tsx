import React from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { CheckCircle, PhoneMissed, X } from 'lucide-react-native';
import { useTheme } from '../contexts/ThemeContext';

interface PostCallFeedbackModalProps {
    visible: boolean;
    otherName?: string;
    loading?: boolean;
    onSelectFeedback: (feedback: string) => void;
    onClose: () => void;
}

export default function PostCallFeedbackModal({
    visible,
    otherName,
    loading = false,
    onSelectFeedback,
    onClose,
}: PostCallFeedbackModalProps) {
    const { colors } = useTheme();

    return (
        <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
            <View style={styles.overlay}>
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={styles.header}>
                        <Text style={[styles.title, { color: colors.text }]}>Call Feedback</Text>
                        <TouchableOpacity onPress={onClose} disabled={loading} style={{ padding: 4 }}>
                            <X size={20} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>
                    <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                        How did your call with {otherName || 'the founder'} go?
                    </Text>

                    {loading ? (
                        <ActivityIndicator size="small" color={colors.primary} style={{ marginVertical: 20 }} />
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
