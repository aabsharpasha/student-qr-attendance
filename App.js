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
  Image,
  ScrollView,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Application from 'expo-application';
import * as Location from 'expo-location';

const { width } = Dimensions.get('window');

const API_ENABLED = true;

//const API_BASE_URL = 'https://orange-dancers-join.loca.lt';
const API_BASE_URL = 'https://student-qr-api-production.up.railway.app';
const ATTENDANCE_API_URL = `${API_BASE_URL}/check-in`;
const PHOTO_MATCH_URL = `${API_BASE_URL}/match-photo`;
const BIND_API_URL = `${API_BASE_URL}/bind-device`;
const DEMO_STUDENT_ID = 'DEMO-STUDENT-001';

// Timezone: Indian Standard Time (Asia/Kolkata) for all date/time display
const TIMEZONE = 'Asia/Kolkata';

// QR validity window — dashboard refresh (30s) + 60s buffer
const QR_MAX_AGE_SECONDS = 90;
// Allow ts up to this many seconds in "future" (phone clock behind server)
const QR_CLOCK_SKEW_TOLERANCE = 120;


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
  const cameraRef = useRef(null);
  const [capturing, setCapturing] = useState(false);
  const [verificationStep, setVerificationStep] = useState('qr'); // 'qr' | 'photo'
  const pendingQrPayload = useRef(null); // { qrPayload, scannedAt, coords } - stored when QR scanned, used after photo match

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

  const sendCheckIn = async (payload) => {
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
    return { response, body, bodyText };
  };

  const LOG = (step, msg, extra) => {
    console.log(`[ATTENDANCE] ${step}:`, msg, extra ?? '');
  };

  const isQrExpired = (qrPayloadStr) => {
    try {
      const qr = JSON.parse(qrPayloadStr);
      let ts = qr.ts != null ? parseInt(qr.ts, 10) : null;
      if (ts == null) return true;
      if (ts > 1e12) ts = Math.floor(ts / 1000);
      const now = Math.floor(Date.now() / 1000);
      const age = now - ts;
      LOG('QR_VALIDITY', `ts=${ts} now=${now} age=${age}s max=${QR_MAX_AGE_SECONDS} skew=${QR_CLOCK_SKEW_TOLERANCE}`, { expired: age > QR_MAX_AGE_SECONDS || age < -QR_CLOCK_SKEW_TOLERANCE });
      if (age > QR_MAX_AGE_SECONDS) return true;
      if (age < -QR_CLOCK_SKEW_TOLERANCE) return true;
      return false;
    } catch (_) {
      return true;
    }
  };

  const handleBarcodeScanned = async ({ data }) => {
    if (processingScan.current) return;
    processingScan.current = true;
    setScanned(true);
    LOG('SCAN', 'QR scanned', { dataLen: data?.length });
    try {
      if (isQrExpired(data)) {
        LOG('SCAN', 'QR expired - showing error');
        setScanResult({
          success: false,
          expired: true,
          title: 'QR Expired',
          message: 'QR code expired. Ask teacher for a new one.',
        });
        processingScan.current = false;
        return;
      }
      const scannedAt = Math.floor(Date.now() / 1000);
      const coords = await getLocation();
      const payload = {
        student_id: studentId ?? DEMO_STUDENT_ID,
        qr_payload: data,
        device_id: deviceId ?? 'unknown',
        scanned_at: scannedAt,
        lat: coords.lat,
        lng: coords.lng,
      };
      pendingQrPayload.current = payload;
      LOG('SCAN', 'QR valid - moving to photo step', { student_id: payload.student_id, lat: payload.lat, lng: payload.lng });
      setVerificationStep('photo');
    } finally {
      processingScan.current = false;
    }
  };

  const captureAndVerifyPhoto = async () => {
    if (!cameraRef.current || capturing || !pendingQrPayload.current) return;
    LOG('PHOTO', 'Starting capture');
    setCapturing(true);
    setSending(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.5, base64: true });
      LOG('PHOTO', 'Photo captured', { hasBase64: !!photo?.base64, hasUri: !!photo?.uri });
      if (!photo?.base64) {
        setScanResult({ success: false, title: 'Capture failed', message: 'Could not get photo data.' });
        setSending(false);
        setCapturing(false);
        return;
      }

      if (!API_ENABLED) {
        setScanResult({
          success: true,
          title: 'Scan recorded',
          message: 'Attendance recorded (API disabled).\n\nPhoto verification skipped.',
        });
        setVerificationStep('qr');
        pendingQrPayload.current = null;
        setSending(false);
        setCapturing(false);
        return;
      }

      LOG('PHOTO_MATCH', 'Calling match-photo API', { student_id: studentId ?? DEMO_STUDENT_ID });
      const matchResp = await fetch(PHOTO_MATCH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student_id: studentId ?? DEMO_STUDENT_ID,
          photo_base64: photo.base64,
        }),
      });
      let matchBody = {};
      try {
        matchBody = await matchResp.json();
      } catch (_) {
        matchBody = {};
      }

      const isMatch = matchResp.ok && (matchBody.match === true || matchBody.matched === true || matchBody.success === true);
      LOG('PHOTO_MATCH', 'Match result', { ok: matchResp.ok, isMatch, score: matchBody.score, body: matchBody });

      const payload = pendingQrPayload.current;
      if (!isMatch) {
        payload.photo_matched = false;
        payload.suspicious_reason = 'Face verification failed';
      } else {
        payload.photo_matched = true;
      }

      LOG('CHECK_IN', 'Calling check-in API', { photo_matched: payload.photo_matched, suspicious_reason: payload.suspicious_reason });
      const { response, body, bodyText } = await sendCheckIn(payload);
      LOG('CHECK_IN', 'Check-in result', { ok: response.ok, status: response.status, body });

      if (response.ok) {
        const isAlreadyChecked = body.status === 'already_checked';
        const message = isAlreadyChecked
          ? (body.message ?? 'Attendance already marked.')
            : isMatch
            ? (body.message ?? body.msg ?? 'Your attendance has been marked.')
            : 'Your attendance has been recorded. The photo did not match our records and has been flagged for verification by your teacher.';
        const title = isAlreadyChecked ? 'Attendance already marked' : isMatch ? 'Attendance marked' : 'Attendance marked';
        const sid = payload?.student_id ?? studentId ?? DEMO_STUDENT_ID;
        setScanResult({
          success: true,
          suspicious: false,
          alreadyChecked: isAlreadyChecked,
          title,
          message,
          photoUri: photo.uri,
          photoMatch: isMatch,
          studentId: sid,
        });
      } else {
        const detail = body.detail;
        let errorMessage = '';
        if (typeof detail === 'string') {
          errorMessage = detail;
        } else if (Array.isArray(detail) && detail.length > 0) {
          errorMessage = detail.map((d) => d.msg ?? d.message ?? JSON.stringify(d)).join('\n');
        } else {
          errorMessage = body.message ?? body.msg ?? body.error ?? (bodyText && bodyText.length < 200 ? bodyText : `Server error (${response.status}).`);
        }
        const isExpired = /expired/i.test(errorMessage);
        const errorTitle = isExpired ? 'QR Expired' : response.status === 400 ? 'Invalid QR' : response.status === 403 ? 'Check-in not allowed' : response.status === 404 ? 'Not found' : 'Error';
        setScanResult({
          success: false,
          expired: isExpired,
          title: errorTitle,
          message: isExpired ? 'QR code expired. Ask teacher for a new one.' : errorMessage,
        });
      }
      setVerificationStep('qr');
      pendingQrPayload.current = null;
    } catch (err) {
      const msg = err.message || 'Failed to verify or mark attendance.';
      const isExpired = /expired/i.test(msg);
      setScanResult({
        success: false,
        expired: isExpired,
        title: isExpired ? 'QR Expired' : 'Error',
        message: isExpired ? 'QR code expired. Ask teacher for a new one.' : (err.name === 'TypeError' && msg.includes('fetch') ? 'Network error. Check your connection and try again.' : msg),
      });
      setVerificationStep('qr');
      pendingQrPayload.current = null;
    } finally {
      setSending(false);
      setCapturing(false);
    }
  };

  const goToHome = () => {
    setScreen('home');
    setScanned(false);
    setScanResult(null);
    setVerificationStep('qr');
    pendingQrPayload.current = null;
  };

  const scanAgain = () => {
    setScanned(false);
    setScanResult(null);
    setVerificationStep('qr');
    pendingQrPayload.current = null;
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

  // Scanner screen: show result, or photo verification, or QR scan
  const showResultScreen = scanned && scanResult !== null;
  const isPhotoStep = verificationStep === 'photo';

  const safeTop = Platform.OS === 'ios' ? 54 : (StatusBar.currentHeight ?? 32);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#1B365D" />
      <View style={[styles.scannerHeader, showResultScreen && styles.scannerHeaderResult, { paddingTop: safeTop + 12 }]}>
        <TouchableOpacity style={[styles.backBtn, { top: safeTop + 8 }]} onPress={isPhotoStep && !sending ? () => { setVerificationStep('qr'); pendingQrPayload.current = null; setScanned(false); } : goToHome}>
          <Text style={styles.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.scannerHeaderTitle}>
          {showResultScreen ? (scanResult?.title ?? 'Result') : isPhotoStep ? 'Verify identity' : 'Scan QR'}
        </Text>
      </View>

      {showResultScreen ? (
        <ScrollView style={styles.resultScreen} contentContainerStyle={styles.resultScreenContent} showsVerticalScrollIndicator={false}>
          {scanResult.photoUri && scanResult.success && (
            <View style={styles.resultPhotoWrap}>
              <View style={styles.resultPhotosRow}>
                <View style={styles.resultPhotoItem}>
                  <Text style={styles.resultPhotoLabel}>Reference</Text>
                  {scanResult.studentId ? (
                    <Image
                      source={{ uri: `${API_BASE_URL}/reference-photo/${encodeURIComponent(scanResult.studentId)}` }}
                      style={[styles.resultPhoto, styles.resultPhotoHalf]}
                      resizeMode="cover"
                    />
                  ) : (
                    <View style={[styles.resultPhoto, styles.resultPhotoHalf, { justifyContent: 'center', alignItems: 'center' }]}>
                      <Text style={{ color: '#999', fontSize: 12 }}>N/A</Text>
                    </View>
                  )}
                </View>
                <View style={styles.resultPhotoItem}>
                  <Text style={styles.resultPhotoLabel}>Captured</Text>
                  <Image source={{ uri: scanResult.photoUri }} style={[styles.resultPhoto, styles.resultPhotoHalf]} resizeMode="cover" />
                </View>
              </View>
              <View style={[styles.resultPhotoBadge, scanResult.photoMatch ? styles.resultPhotoBadgeSuccess : styles.resultPhotoBadgeSuspicious]}>
                <Text style={styles.resultPhotoBadgeText}>{scanResult.photoMatch ? '✓ Photo match' : '! Photo mismatch'}</Text>
              </View>
            </View>
          )}
          <View style={[styles.resultIconWrap, scanResult.success ? (scanResult.suspicious ? styles.resultIconSuspicious : styles.resultIconSuccess) : (scanResult.expired ? styles.resultIconExpired : styles.resultIconError)]}>
            <Text style={styles.resultIcon}>{scanResult.success ? (scanResult.suspicious ? '!' : '✓') : (scanResult.expired ? '⏱' : '✕')}</Text>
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
        </ScrollView>
      ) : (
        <>
          <View style={styles.scannerWrap}>
            <CameraView
              ref={cameraRef}
              facing={isPhotoStep ? 'front' : 'back'}
              onBarcodeScanned={!isPhotoStep && !scanned ? handleBarcodeScanned : undefined}
              barcodeScannerSettings={!isPhotoStep ? { barcodeTypes: ['qr'] } : undefined}
              style={styles.scanner}
            />
            {isPhotoStep ? (
              <>
                <View style={styles.photoStepOverlay} pointerEvents="box-none">
                  <Text style={styles.photoStepTitle}>Verify your identity</Text>
                  <Text style={styles.photoStepDesc}>Position your face in the oval and take a selfie</Text>
                  <View style={styles.faceFrameOval} />
                </View>
                <TouchableOpacity
                  style={[styles.captureBtn, capturing && styles.captureBtnDisabled]}
                  onPress={captureAndVerifyPhoto}
                  disabled={capturing}
                >
                  <Text style={styles.captureBtnText}>{capturing ? 'Verifying…' : 'Capture & verify'}</Text>
                </TouchableOpacity>
              </>
            ) : (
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
            )}
          </View>
          {sending && (
            <View style={styles.sendingOverlay}>
              <Text style={styles.sendingText}>{capturing ? 'Verifying identity...' : 'Marking attendance...'}</Text>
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
  warning: '#ED6C02', // Amber — recorded but flagged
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
    paddingBottom: 16,
    paddingHorizontal: 16,
    backgroundColor: COLORS.schoolNavy,
    minHeight: 56,
  },
  scannerHeaderResult: { backgroundColor: COLORS.schoolNavy },
  backBtn: {
    position: 'absolute',
    left: 16,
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

  photoStepOverlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-start', alignItems: 'center', paddingTop: 48, backgroundColor: 'transparent' },
  photoStepTitle: { color: '#fff', fontSize: 20, fontWeight: '700', marginBottom: 8, textAlign: 'center' },
  photoStepDesc: { color: 'rgba(255,255,255,0.9)', fontSize: 15, textAlign: 'center', paddingHorizontal: 24 },
  faceFrameOval: {
    marginTop: 32,
    width: Math.min(width * 0.88, 300),
    height: Math.min(width * 0.88, 300),
    borderRadius: Math.min(width * 0.88, 300) / 2,
    borderWidth: 3,
    borderColor: 'rgba(255,255,255,0.9)',
    backgroundColor: 'transparent',
  },

  resultScreen: { flex: 1, backgroundColor: '#f5f5f5' },
  resultScreenContent: { paddingHorizontal: 24, paddingTop: 32, paddingBottom: 40, alignItems: 'center' },
  resultPhotoWrap: { marginBottom: 20, width: '100%', alignItems: 'center' },
  resultPhotosRow: { flexDirection: 'row', justifyContent: 'center', marginBottom: 4 },
  resultPhotoItem: { alignItems: 'center', flex: 1, maxWidth: (width - 48 - 16) / 2, marginHorizontal: 8 },
  resultPhotoLabel: { fontSize: 12, fontWeight: '600', color: '#666', marginBottom: 6 },
  resultPhoto: { width: Math.min(width - 48, 200), height: Math.min(width - 48, 200), borderRadius: 12, backgroundColor: '#e0e0e0' },
  resultPhotoHalf: { width: Math.min((width - 48 - 16) / 2, 140), height: Math.min((width - 48 - 16) / 2, 140) },
  resultPhotoBadge: { marginTop: 10, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8, alignSelf: 'center' },
  resultPhotoBadgeSuccess: { backgroundColor: COLORS.success },
  resultPhotoBadgeSuspicious: { backgroundColor: COLORS.warning },
  resultPhotoBadgeText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  resultIconWrap: { width: 80, height: 80, borderRadius: 40, justifyContent: 'center', alignItems: 'center', marginBottom: 24 },
  resultIconSuccess: { backgroundColor: COLORS.success },
  resultIconSuspicious: { backgroundColor: '#E65100' },
  resultIconExpired: { backgroundColor: '#F57C00' },
  resultIconError: { backgroundColor: COLORS.error },
  resultIcon: { color: '#fff', fontSize: 40, fontWeight: '700' },
  resultTitle: { fontSize: 22, fontWeight: '700', color: COLORS.schoolNavy, marginBottom: 12, textAlign: 'center' },
  resultMessage: { fontSize: 15, color: '#444', textAlign: 'center', lineHeight: 22, marginBottom: 32 },
  resultActions: { width: '100%' },
  resultBtnPrimary: { backgroundColor: COLORS.schoolNavy, paddingVertical: 16, borderRadius: 12, alignItems: 'center', marginBottom: 14 },
  resultBtnPrimaryText: { color: '#fff', fontSize: 17, fontWeight: '600' },
  resultBtnSecondary: { backgroundColor: 'transparent', paddingVertical: 14, alignItems: 'center', borderWidth: 2, borderColor: COLORS.schoolNavy, borderRadius: 12 },
  resultBtnSecondaryText: { color: COLORS.schoolNavy, fontSize: 16, fontWeight: '600' },
  captureBtn: {
    position: 'absolute',
    bottom: 36,
    alignSelf: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)'
  },
  captureBtnDisabled: { opacity: 0.6 },
  captureBtnText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});
