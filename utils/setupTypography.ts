import { Platform, StyleSheet, Text, TextInput } from 'react-native';

function resolveJakartaFont(weight: any): string {
    const w = String(weight ?? '400').toLowerCase();
    if (w === 'bold' || w === '700' || w === '800' || w === '900') {
        return 'PlusJakartaSans_700Bold';
    }
    if (w === '600' || w === 'semibold') {
        return 'PlusJakartaSans_600SemiBold';
    }
    if (w === '500' || w === 'medium') {
        return 'PlusJakartaSans_500Medium';
    }
    return 'PlusJakartaSans_400Regular';
}

function withAppFontStyle(rawStyle: any) {
    const flat: any = rawStyle ? StyleSheet.flatten(rawStyle) : null;
    if (flat?.fontFamily) {
        return rawStyle;
    }
    if (Platform.OS === 'web') {
        return [rawStyle, { fontFamily: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif" }];
    }
    const fontFamily = resolveJakartaFont(flat?.fontWeight);
    // Android renders custom weighted .ttf cleanly without synthetic bolding when fontWeight is omitted
    return [rawStyle, Platform.OS === 'android' ? { fontFamily, fontWeight: undefined } : { fontFamily }];
}

let patched = false;

/**
 * Applies Plus Jakarta Sans globally to React Native Text and TextInput components
 * without touching explicit monospace/icon font overrides.
 */
export function applyGlobalTypography() {
    if (patched) return;
    patched = true;

    try {
        const TextAny = Text as any;
        if (typeof TextAny?.render === 'function') {
            const origTextRender = TextAny.render;
            TextAny.render = function (props: any, ref: any) {
                return origTextRender.call(this, { ...props, style: withAppFontStyle(props?.style) }, ref);
            };
        }

        const InputAny = TextInput as any;
        if (typeof InputAny?.render === 'function') {
            const origInputRender = InputAny.render;
            InputAny.render = function (props: any, ref: any) {
                return origInputRender.call(this, { ...props, style: withAppFontStyle(props?.style) }, ref);
            };
        }
    } catch {
        // Fallback cleanly to component-level fontFamily styling
    }
}
