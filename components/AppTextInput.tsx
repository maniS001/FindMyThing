import React, { forwardRef, useState } from 'react';
import { TextInput, TextInputProps } from 'react-native';
import { useTheme } from '../contexts/ThemeContext';

export interface AppTextInputProps extends TextInputProps {
    /** When true, applies the shared visible border color (darker/bolder in light theme) and focus ring. */
    bordered?: boolean;
    /** Optional override for focused border color (defaults to colors.primary). */
    focusedBorderColor?: string;
}

/**
 * Shared TextInput wrapper that enforces dull placeholders, hides placeholder text on focus,
 * and applies stronger border contrast in light theme when `bordered` is enabled.
 */
const AppTextInput = forwardRef<TextInput, AppTextInputProps>(function AppTextInput(
    {
        bordered = false,
        focusedBorderColor,
        placeholder,
        placeholderTextColor,
        onFocus,
        onBlur,
        style,
        ...props
    },
    ref
) {
    const { theme, colors } = useTheme();
    const [isFocused, setIsFocused] = useState(false);

    return (
        <TextInput
            ref={ref}
            {...props}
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
            style={[
                style,
                bordered && {
                    borderColor: isFocused
                        ? (focusedBorderColor ?? colors.primary)
                        : colors.inputBorder,
                    borderWidth: isFocused ? 2 : (theme === 'light' ? 1.5 : 1),
                },
            ]}
        />
    );
});

export default AppTextInput;
