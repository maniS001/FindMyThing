import { StyleSheet, View, ViewProps } from 'react-native';
import { useTheme } from '../contexts/ThemeContext';

export default function Card({ children, style, ...props }: ViewProps) {
    const { colors } = useTheme();

    return (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }, style]} {...props}>
            {children}
        </View>
    );
}

const styles = StyleSheet.create({
    card: {
        borderRadius: 20,
        padding: 16,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.06,
        shadowRadius: 20,
        elevation: 3,
        borderWidth: 1,
    },
});
