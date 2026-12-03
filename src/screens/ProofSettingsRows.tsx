import type { MainNavigation } from '../navigation';
import { SettingsRow } from '../components/SettingsRow';

/** Proof-mode Settings rows. Required only when EXPO_PUBLIC_PROOF_MODE===1 so Metro can drop this module from store builds. */
export function ProofSettingsRows({ navigation }: { navigation: MainNavigation }) {
  return (
    <>
      <SettingsRow
        label="Post-quantum proof (test build)"
        detail="Runs PQ, backup, shield and Bitcoin checks on this device"
        onPress={() => navigation.navigate('ProofPq')}
      />
      <SettingsRow
        label="Proof screens (test build)"
        detail="Live previews, nothing is sent"
        onPress={() => navigation.navigate('Proof')}
      />
    </>
  );
}
