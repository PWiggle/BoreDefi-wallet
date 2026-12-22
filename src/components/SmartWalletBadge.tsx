import { Text, View } from 'react-native';

import { useThemedStyles, type Theme } from '../context/ThemeContext';

type Props = {
  deployed: boolean | null;
};

function badgeStyles({ colors, radius, spacing }: Theme) {
  return {
    wrap: {
      alignSelf: 'flex-start' as const,
      backgroundColor: colors.accentDim,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.sm,
      paddingVertical: 4,
    },
    text: {
      color: colors.accent,
      fontSize: 12,
      fontWeight: '800' as const,
    },
  };
}

export function SmartWalletBadge({ deployed }: Props) {
  const styles = useThemedStyles(badgeStyles);
  const status = deployed === true ? 'Deployed' : deployed === false ? 'Counterfactual' : 'Checking';
  return (
    <View style={styles.wrap} accessibilityLabel={`Passkey Smart Wallet, ${status}`}>
      <Text style={styles.text}>{`Passkey Smart Wallet · ${status}`}</Text>
    </View>
  );
}
