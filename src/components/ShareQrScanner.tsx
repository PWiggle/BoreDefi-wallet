import { useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';

import { Button } from './Button';
import { useTheme } from '../context/ThemeContext';

/** Full-screen QR scanner used to read one encrypted share on restore. Returns the raw QR text. */
export function ShareQrScanner({ visible, onScan, onClose }: { visible: boolean; onScan: (text: string) => void; onClose: () => void }) {
  const { colors } = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [done, setDone] = useState(false);
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.wrap, { backgroundColor: colors.bg }]}>
        <Text style={{ color: colors.text, marginBottom: 12 }}>Point the camera at a share QR code.</Text>
        {permission?.granted ? (
          <View style={styles.camera}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={({ data }) => {
                if (done) return;
                setDone(true);
                onScan(data);
                setTimeout(() => setDone(false), 500);
              }}
            />
          </View>
        ) : (
          <Button label="Allow camera" onPress={requestPermission} />
        )}
        <Button label="Cancel" variant="secondary" onPress={onClose} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, padding: 16, paddingTop: 48 },
  camera: { flex: 1, borderRadius: 16, overflow: 'hidden', marginBottom: 12 },
});
