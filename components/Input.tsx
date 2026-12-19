import { useState } from 'react';
import { StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';
import { useTheme } from '../contexts/ThemeContext';

interface InputProps extends TextInputProps {
    label?: string;
    error?: string;
}

export default function Input({
    label,
    error,
    style,
    placeholder,
    placeholderTextColor,
    onFocus,
    onBlur,
    ...props
}: InputProps) {
    const { colors } = useTheme();
    const [isFocused, setIsFocused] = useState(false);

    return (
        <View style={styles.container}>
            {label && <Text style={[styles.label, { color: colors.textSecondary }]}>{label}</Text>}
            <TextInput
                {...props}
                style={[
                    styles.input,
                    props.multiline && { height: 120, textAlignVertical: 'top', paddingTop: 16 },
                    {
                        backgroundColor: colors.surfaceLow,
                        borderColor: error ? colors.error : (isFocused ? colors.primary : colors.border),
                        borderWidth: isFocused ? 2 : 1,
                        color: colors.text
                    },
                    error ? styles.inputError : null,
                    style
                ]}
                placeholder={isFocused ? '' : placeholder}
                placeholderTextColor={placeholderTextColor ?? colors.placeholder}
                onFocus={(e) => {
                    setIsFocused(true);
                    onFocus?.(e);
                }}
                onBlur={(e) => {
                    setIsFocused(false);
                    onBlur?.(e);
                }}
            />
            {error && <Text style={[styles.errorText, { color: colors.error }]}>{error}</Text>}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        marginBottom: 16,
        width: '100%',
    },
    label: {
        fontSize: 12.5,
        fontWeight: '600',
        marginBottom: 6,
    },
    input: {
        height: 46,
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 14,
        fontSize: 14,
    },
    inputError: {
        borderWidth: 2,
    },
    errorText: {
        fontSize: 11,
        marginTop: 4,
    },
});
