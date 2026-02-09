import React, { useState, useRef, useEffect } from 'react';
import {
  Text,
  View,
  StyleSheet,
  TouchableOpacity,
  Platform,
  StatusBar,
  Dimensions,
  FlatList,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Application from 'expo-application';
import * as Location from 'expo-location';

const { width } = Dimensions.get('window');

const API_ENABLED = true;

const API_BASE_URL = 'https://seven-jeans-stop.loca.lt';
const ATTENDANCE_API_URL = `${API_BASE_URL}/check-in`;
const BIND_API_URL = `${API_BASE_URL}/bind-device`;
const DEMO_STUDENT_ID = 'DEMO-STUDENT-001';


// School theme
const SCHOOL_NAME = 'Lincoln High School';
const SCHOOL_TAGLINE = 'Student Attendance';

export default function App() {
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState(false);
  const [screen, setScreen] = useState('onboarding');
  const [sending, setSending] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [deviceId, setDeviceId] = useState(null);
  const [studentId, setStudentId] = useState(null);
  const [binding, setBinding] = useState(false);
  const processingScan = useRef(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        if (Platform.OS === 'android') {
          const id = await Application.getAndroidId();
          if (mounted) setDeviceId(id);
        } else if (Platform.OS === 'ios') {
          const id = await Application.getIosIdForVendorAsync();
          if (mounted) setDeviceId(id ?? 'unknown');
        } else {
          if (mounted) setDeviceId('unknown');
        }
      } catch (_) {
        if (mounted) setDeviceId('unknown');
      }
    })();
    return () => { mounted = false; };
  }, []);

  const getLocation = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return { lat: null, lng: null };
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low });
      return { lat: loc.coords.latitude, lng: loc.coords.longitude };
    } catch (_) {
      return { lat: null, lng: null };
    }
  };

  const formatQrDetails = (rawQr) => {
    try {
      const q = JSON.parse(rawQr);
      const lines = [
        'QR code details:',
        `Class ID: ${q.class_id ?? '—'}`,
        `Class: ${q.class_name ?? '—'}`,
        `Teacher: ${q.teacher ?? '—'}`,
        `Location: ${q.location ?? '—'}`,
        `Type: ${q.type ?? '—'}`,
        `Timestamp: ${q.ts ?? '—'}`,
        `Signature: ${(q.sig ?? '').slice(0, 16)}…`,
      ];
      return lines.join('\n');
    } catch (_) {
      return `QR (raw): ${rawQr.slice(0, 80)}${rawQr.length > 80 ? '…' : ''}`;
    }
  };

  const formatPayloadSummary = (payload) => {
    return [
      '',
      'Payload sent to API:',
      `student_id: ${payload.student_id}`,
      `device_id: ${(payload.device_id ?? 'unknown').length > 12 ? (payload.device_id ?? 'unknown').slice(0, 12) + '…' : (payload.device_id ?? 'unknown')}`,
      `scanned_at: ${payload.scanned_at}`,
      `lat: ${payload.lat ?? 'null'} / lng: ${payload.lng ?? 'null'}`,
      `qr_payload: (${payload.qr_payload?.length ?? 0} chars)`,
    ].join('\n');
  };

  const handleBarcodeScanned = async ({ data }) => {
    if (processingScan.current) return;
    processingScan.current = true;
    setScanned(true);
    setSending(true);
    const scannedAt = Math.floor(Date.now() / 1000);
    try {
      const coords = await getLocation();
      const payload = {
        student_id: studentId ?? DEMO_STUDENT_ID,
        qr_payload: data,
        device_id: deviceId ?? 'unknown',
        scanned_at: scannedAt,
        lat: coords.lat,
        lng: coords.lng,
      };

      const qrDetails = formatQrDetails(data);
      const payloadSummary = formatPayloadSummary(payload);

      if (!API_ENABLED) {
        setScanResult({
          success: true,
          title: 'Scan recorded',
          message: 'Attendance recorded (API disabled).\n\n' + qrDetails,
        });
        setSending(false);
        processingScan.current = false;
        return;
      }

      console.log("📦 Payload:", JSON.stringify(payload, null, 2));
      const response = await fetch(ATTENDANCE_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      let body = {};
      let bodyText = '';
      try {
        bodyText = await response.text();
        if (bodyText) body = JSON.parse(bodyText);
      } catch (_) {
        body = {};
      }

      if (response.ok) {
        const message = body.message ?? body.msg ?? 'Your attendance has been marked.';
        setScanResult({ success: true, title: 'Attendance marked', message });
        setSending(false);
        processingScan.current = false;
        return;
      }

      const detail = body.detail;
      let errorMessage = '';
      if (typeof detail === 'string') {
        errorMessage = detail;
      } else if (Array.isArray(detail) && detail.length > 0) {
        errorMessage = detail.map((d) => d.msg ?? d.message ?? JSON.stringify(d)).join('\n');
      } else if (body.message ?? body.msg ?? body.error) {
        errorMessage = String(body.message ?? body.msg ?? body.error);
      }
      if (!errorMessage) {
        if (response.status === 404) {
          errorMessage = 'Endpoint not found. Make sure the API URL ends with /check-in';
        } else {
          errorMessage = bodyText && bodyText.length < 200 ? bodyText : `Server error (${response.status}). Please try again later.`;
        }
      }

      const errorTitle = response.status === 400 ? 'Invalid QR' : response.status === 403 ? 'Check-in not allowed' : response.status === 404 ? 'Not found' : 'Error';
      setScanResult({ success: false, title: errorTitle, message: errorMessage });
    } catch (err) {
      const msg = err.message || 'Failed to mark attendance.';
      setScanResult({
        success: false,
        title: 'Error',
        message: err.name === 'TypeError' && msg.includes('fetch') ? 'Network error. Check your connection and try again.' : msg,
      });
    } finally {
      setSending(false);
      processingScan.current = false;
    }
  };

  const goToHome = () => {
    setScreen('home');
    setScanned(false);
    setScanResult(null);
  };

  const scanAgain = () => {
    setScanned(false);
    setScanResult(null);
  };

 
  const demoIds = ['STU_001', 'STU_002', 'STU_003', 'STU_004', 'STU_005'];

  const bindStudent = async (id) => {
    setBinding(true);
    setScanResult(null);
    try {
      const dId = deviceId ?? 'unknown';
      const url = `${BIND_API_URL}?student_id=${encodeURIComponent(id)}&device_id=${encodeURIComponent(dId)}`;
      const resp = await fetch(url, { method: 'POST' });
      const text = await resp.text();
      let body = {};
      try { body = text ? JSON.parse(text) : {}; } catch (_) { body = {}; }
      if (resp.ok) {
        setStudentId(id);
        setScreen('home');
        // Do not show a bound message after successful bind (silent success)
        setScanResult(null);
      } else {
        const detail = body.detail ?? body.message ?? text ?? 'Binding failed';
        setScanResult({ success: false, title: 'Bind failed', message: String(detail) });
      }
    } catch (err) {
      setScanResult({ success: false, title: 'Network error', message: err.message ?? String(err) });
    } finally {
      setBinding(false);
    }
  };

  if (screen === 'onboarding') {
    return (
      <View style={styles.homeContainer}>
        <StatusBar barStyle="dark-content" backgroundColor="#f5f5f5" />
        <View style={styles.homeHeader}>
          <Text style={styles.homeSchoolName}>{SCHOOL_NAME}</Text>
          <Text style={styles.homeTagline}>{SCHOOL_TAGLINE}</Text>
        </View>
        <View style={styles.homeGreetingWrap}>
          <Text style={styles.homeGreeting}>Hello! {studentId ?? 'Student'}</Text>
        </View>
        <View style={styles.homeCard}>
          <View style={styles.homeCardBadge}>
            <Text style={styles.homeCardBadgeText}>Onboarding</Text>
          </View>
          <Text style={styles.homeCardTitle}>Select a student ID</Text>
          <Text style={styles.homeCardDesc}>Choose one of the demo student IDs to bind this device.</Text>
          {binding ? (
            <ActivityIndicator size="large" color={COLORS.schoolNavy} style={{ marginTop: 18 }} />
          ) : (
            <FlatList
              data={demoIds}
              keyExtractor={(it) => it}
              style={{ marginTop: 8 }}
              renderItem={({ item }) => (
                <TouchableOpacity style={{ paddingVertical: 12 }} onPress={() => bindStudent(item)}>
                  <Text style={{ fontSize: 16, color: COLORS.schoolNavy }}>{item}</Text>
                </TouchableOpacity>
              )}
            />
          )}
          
        </View>
        {scanResult && (
          <View style={{ padding: 16 }}>
            <Text style={{ fontWeight: '700', color: scanResult.success ? COLORS.success : COLORS.error }}>{scanResult.title}</Text>
            <Text style={{ marginTop: 8, color: '#333' }}>{scanResult.message}</Text>
          </View>
        )}
      </View>
    );
  }

  if (!permission) {
    return (
      <View style={styles.loadingContainer}>
        <StatusBar barStyle="light-content" backgroundColor="#1B365D" />
        <View style={styles.centerContent}><Text style={styles.loadingText}>Loading...</Text></View>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.permissionContainer}>
        <StatusBar barStyle="light-content" backgroundColor="#1B365D" />
        <View style={styles.permissionCard}>
          <Text style={styles.permissionTitle}>{SCHOOL_NAME}</Text>
          <Text style={styles.permissionSubtitle}>{SCHOOL_TAGLINE}</Text>
          <Text style={styles.permissionText}>Camera access is required to scan the class QR code for attendance.</Text>
          <TouchableOpacity style={styles.primaryButton} onPress={requestPermission}>
            <Text style={styles.primaryButtonText}>Allow camera access</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // Home screen
  if (screen === 'home') {
    return (
      <View style={styles.homeContainer}>
        <StatusBar barStyle="dark-content" backgroundColor="#f5f5f5" />
        <View style={styles.homeHeader}>
          <Text style={styles.homeSchoolName}>{SCHOOL_NAME}</Text>
          <Text style={styles.homeTagline}>{SCHOOL_TAGLINE}</Text>
        </View>
        <View style={styles.homeCard}>
          <View style={styles.homeCardBadge}>
            <Text style={styles.homeCardBadgeText}>Attendance</Text>
          </View>
          <Text style={styles.homeCardTitle}>Mark your attendance</Text>
          <Text style={styles.studentIdLabel}>Student ID: <Text style={styles.studentIdValue}>{studentId ?? 'Not bound'}</Text></Text>
          <Text style={styles.homeCardDesc}>Scan the QR code shown in class to mark yourself present.</Text>
          <TouchableOpacity style={styles.studentAttendanceBtn} onPress={() => setScreen('scanner')} activeOpacity={0.85}>
            <Text style={styles.studentAttendanceBtnText}>Scan for attendance</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // Scanner screen: show result (camera closed) or camera
  const showResultScreen = scanned && scanResult !== null;

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={showResultScreen ? '#1B365D' : '#1B365D'} />
      <View style={[styles.scannerHeader, showResultScreen && styles.scannerHeaderResult]}>
        <TouchableOpacity style={styles.backBtn} onPress={goToHome}>
          <Text style={styles.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.scannerHeaderTitle}>{showResultScreen ? 'Result' : 'Scan QR'}</Text>
      </View>

      {showResultScreen ? (
        <View style={styles.resultScreen}>
          <View style={[styles.resultIconWrap, scanResult.success ? styles.resultIconSuccess : styles.resultIconError]}>
            <Text style={styles.resultIcon}>{scanResult.success ? '✓' : '✕'}</Text>
          </View>
          <Text style={styles.resultTitle}>{scanResult.title}</Text>
          <Text style={styles.resultMessage}>{scanResult.message}</Text>
          <View style={styles.resultActions}>
            <TouchableOpacity style={styles.resultBtnPrimary} onPress={scanAgain}>
              <Text style={styles.resultBtnPrimaryText}>Scan again</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.resultBtnSecondary} onPress={goToHome}>
              <Text style={styles.resultBtnSecondaryText}>Back to home</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <>
          <View style={styles.scannerWrap}>
            <CameraView
              onBarcodeScanned={scanned ? undefined : handleBarcodeScanned}
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              style={styles.scanner}
            />
            <View style={styles.overlay} pointerEvents="box-none">
              <View style={styles.unfocusedContainer} />
              <View style={styles.focusedContainer}>
                <View style={[styles.corner, styles.cornerTL]} />
                <View style={[styles.corner, styles.cornerTR]} />
                <View style={[styles.corner, styles.cornerBL]} />
                <View style={[styles.corner, styles.cornerBR]} />
              </View>
              <View style={styles.unfocusedContainer} />
            </View>
          </View>
          {scanned && sending && (
            <View style={styles.sendingOverlay}>
              <Text style={styles.sendingText}>Marking attendance...</Text>
            </View>
          )}
        </>
      )}
    </View>
  );
}

const COLORS = {
  schoolNavy: '#1B365D',
  schoolGold: '#C9A227',
  schoolNavyLight: '#2A4A7A',
  success: '#2E7D32',
  error: '#C62828',
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  loadingContainer: { flex: 1, backgroundColor: COLORS.schoolNavy },
  centerContent: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  loadingText: { color: '#fff', fontSize: 16 },

  permissionContainer: { flex: 1, backgroundColor: COLORS.schoolNavy, justifyContent: 'center', alignItems: 'center', padding: 24 },
  permissionCard: { backgroundColor: '#fff', borderRadius: 16, padding: 28, width: '100%', maxWidth: 340, alignItems: 'center' },
  permissionTitle: { fontSize: 22, fontWeight: '700', color: COLORS.schoolNavy, textAlign: 'center', marginBottom: 4 },
  permissionSubtitle: { fontSize: 14, color: COLORS.schoolGold, fontWeight: '600', marginBottom: 20 },
  permissionText: { fontSize: 15, color: '#555', textAlign: 'center', marginBottom: 24, lineHeight: 22 },

  homeContainer: { flex: 1, backgroundColor: '#f5f5f5' },
  homeHeader: { backgroundColor: COLORS.schoolNavy, paddingTop: Platform.OS === 'ios' ? 56 : 48, paddingBottom: 28, paddingHorizontal: 24 },
  homeSchoolName: { fontSize: 24, fontWeight: '700', color: '#fff' },
  homeTagline: { fontSize: 14, color: 'rgba(255,255,255,0.85)', marginTop: 4 },
  homeCard: {
    marginHorizontal: 20,
    marginTop: -12,
    padding: 24,
    backgroundColor: '#fff',
    borderRadius: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 4,
  },
  homeCardBadge: { alignSelf: 'flex-start', backgroundColor: COLORS.schoolGold, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, marginBottom: 12 },
  homeCardBadgeText: { fontSize: 12, fontWeight: '700', color: '#fff', letterSpacing: 0.5 },
  homeCardTitle: { fontSize: 20, fontWeight: '600', color: '#1B365D' },
  homeCardDesc: { fontSize: 14, color: '#666', marginTop: 8, marginBottom: 22, lineHeight: 20 },
  homeGreetingWrap: { paddingHorizontal: 24, paddingTop: 12 },
  homeGreeting: { fontSize: 16, color: '#333', fontWeight: '600', marginBottom: 6 },
  studentIdLabel: { fontSize: 14, color: '#444', marginTop: 8 },
  studentIdValue: { fontWeight: '700', color: COLORS.schoolNavy },
  studentAttendanceBtn: {
    backgroundColor: COLORS.schoolNavy,
    paddingVertical: 16,
    borderRadius: 12,
    alignItems: 'center',
  },
  studentAttendanceBtnText: { color: '#fff', fontSize: 17, fontWeight: '600' },

  primaryButton: { backgroundColor: COLORS.schoolNavy, paddingVertical: 14, paddingHorizontal: 28, borderRadius: 10 },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '600' },

  scannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: Platform.OS === 'ios' ? 56 : 48,
    paddingBottom: 16,
    paddingHorizontal: 16,
    backgroundColor: COLORS.schoolNavy,
    minHeight: 56,
  },
  scannerHeaderResult: { backgroundColor: COLORS.schoolNavy },
  backBtn: {
    position: 'absolute',
    left: 16,
    top: Platform.OS === 'ios' ? 56 : 48,
    bottom: 16,
    justifyContent: 'center',
    paddingVertical: 8,
    paddingRight: 8,
  },
  backBtnText: { color: '#fff', fontSize: 16 },
  scannerHeaderTitle: { fontSize: 18, fontWeight: '600', color: '#fff' },

  scannerWrap: { flex: 1, position: 'relative' },
  scanner: { ...StyleSheet.absoluteFillObject },
  overlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  focusedContainer: { width: Math.min(width * 0.75, 260), height: Math.min(width * 0.75, 260), position: 'relative' },
  unfocusedContainer: { flex: 1, width: '100%' },
  corner: { position: 'absolute', width: 32, height: 32, borderColor: '#fff' },
  cornerTL: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4 },
  cornerTR: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4 },
  cornerBL: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4 },
  cornerBR: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4 },

  sendingOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center' },
  sendingText: { color: '#fff', fontSize: 17, fontWeight: '500' },

  resultScreen: { flex: 1, backgroundColor: '#f5f5f5', paddingHorizontal: 24, paddingTop: 32, alignItems: 'center' },
  resultIconWrap: { width: 80, height: 80, borderRadius: 40, justifyContent: 'center', alignItems: 'center', marginBottom: 24 },
  resultIconSuccess: { backgroundColor: COLORS.success },
  resultIconError: { backgroundColor: COLORS.error },
  resultIcon: { color: '#fff', fontSize: 40, fontWeight: '700' },
  resultTitle: { fontSize: 22, fontWeight: '700', color: COLORS.schoolNavy, marginBottom: 12, textAlign: 'center' },
  resultMessage: { fontSize: 15, color: '#444', textAlign: 'center', lineHeight: 22, marginBottom: 32 },
  resultActions: { width: '100%' },
  resultBtnPrimary: { backgroundColor: COLORS.schoolNavy, paddingVertical: 16, borderRadius: 12, alignItems: 'center', marginBottom: 14 },
  resultBtnPrimaryText: { color: '#fff', fontSize: 17, fontWeight: '600' },
  resultBtnSecondary: { backgroundColor: 'transparent', paddingVertical: 14, alignItems: 'center', borderWidth: 2, borderColor: COLORS.schoolNavy, borderRadius: 12 },
  resultBtnSecondaryText: { color: COLORS.schoolNavy, fontSize: 16, fontWeight: '600' },
});
