import DateTimePicker from '@react-native-community/datetimepicker';
import { Clock, X } from 'lucide-react-native';
import { useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View, ViewStyle } from 'react-native';
import { useTheme } from '../contexts/ThemeContext';
import { formatTimeDisplay, parseTimeToDate, toHtml24Time } from '../utils/dateTimeHelpers';

interface TimePickerProps {
    label: string;
    value: string;
    onChange: (time: string) => void;
    style?: ViewStyle;
}

export default function TimePicker({ label, value, onChange, style }: TimePickerProps) {
    const { theme, colors } = useTheme();
    const [show, setShow] = useState(false);

    const handleChange = (_event: any, selectedDate?: Date) => {
        if (Platform.OS === 'android') {
            setShow(false);
        }
        if (selectedDate) {
            onChange(formatTimeDisplay(selectedDate));
        }
    };

    if (Platform.OS === 'web') {
        return (
            <View style={[styles.container, style]}>
                <Text style={[styles.label, { color: colors.textSecondary }]}>{label}</Text>
                <View style={[styles.input, { backgroundColor: colors.surface, borderColor: colors.inputBorder, borderWidth: theme === 'light' ? 1.5 : 1 }]}>
                    {/* @ts-ignore */}
                    <input
                        type="time"
                        value={value ? toHtml24Time(value) : ''}
                        onChange={(e: any) => {
                            const raw = e?.target?.value || '';
                            if (!raw) {
                                onChange('');
                                return;
                            }
                            onChange(formatTimeDisplay(parseTimeToDate(raw)));
                        }}
                        style={{
                            border: 'none',
                            backgroundColor: 'transparent',
                            color: colors.text,
                            fontSize: 16,
                            flex: 1,
                            height: '100%',
                            outline: 'none',
                            fontFamily: 'System',
                            padding: 0,
                            margin: 0,
                        }}
                    />
                    {!!value && (
                        <TouchableOpacity onPress={() => onChange('')} style={{ padding: 4 }}>
                            <X size={16} color={colors.textSecondary} />
                        </TouchableOpacity>
                    )}
                </View>
            </View>
        );
    }

    return (
        <View style={[styles.container, style]}>
            <Text style={[styles.label, { color: colors.textSecondary }]}>{label}</Text>
            <TouchableOpacity
                onPress={() => setShow(true)}
                style={[styles.input, { backgroundColor: colors.surface, borderColor: colors.inputBorder, borderWidth: theme === 'light' ? 1.5 : 1 }]}
                activeOpacity={0.75}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                    <Clock size={18} color={value ? colors.primary : colors.textSecondary} />
                    <Text style={[styles.inputText, { color: value ? colors.text : colors.placeholder }]}>
                        {value || 'Select approximate time (optional)'}
                    </Text>
                </View>
                {!!value && (
                    <TouchableOpacity
                        onPress={(e) => {
                            e.stopPropagation?.();
                            onChange('');
                        }}
                        style={{ padding: 4 }}
                    >
                        <X size={16} color={colors.textSecondary} />
                    </TouchableOpacity>
                )}
            </TouchableOpacity>

            {show && (
                <DateTimePicker
                    value={parseTimeToDate(value)}
                    mode="time"
                    is24Hour={false}
                    display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                    onChange={handleChange}
                />
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: { marginBottom: 16 },
    label: { fontSize: 14, fontWeight: '500', marginBottom: 6, marginLeft: 4 },
    input: {
        borderRadius: 12,
        paddingHorizontal: 16,
        height: 52,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    inputText: { fontSize: 15 },
});
