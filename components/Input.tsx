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
    const { theme, colors } = useTheme();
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
                        backgroundColor: colors.surface,
                        borderColor: error ? colors.error : (isFocused ? colors.primary : colors.inputBorder),
                        borderWidth: isFocused ? 2 : (theme === 'light' ? 1.5 : 1),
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
        fontSize: 14,
        fontWeight: '500',
        marginBottom: 8,
    },
    input: {
        height: 52,
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 16,
        fontSize: 16,
    },
    inputError: {
        borderWidth: 2,
    },
    errorText: {
        fontSize: 12,
        marginTop: 4,
    },
});
