import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  LayoutDashboard,
  FileText,
  Award,
  ShieldCheck,
  LogOut,
  Menu,
  X,
  Lock,
  Clock,
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  Loader2,
  RefreshCw,
  Printer,
  Search,
  ListChecks,
  Calendar,
  Ban,
  Play,
  Maximize,
  Wifi,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { db, withFirestoreTimeout } from '../../lib/firebase';
import {
  collection,
  query,
  where,
  getDocs,
  getDoc,
  doc,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { Exam, Setting, StudentSession, Subject } from '../../types';
import { StudentExamCard } from '../../components/StudentExamCard';
import { deduplicateStudentSessions } from '../../utils/sessionUtils';
import brandLogo from '../../assets/images/logo1.png';

type PortalTab = 'dashboard' | 'ujian' | 'nilai' | 'tata-tertib';

const normalizeClassKey = (str: string): string => {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/[\u00A0\s]+/g, ' ')
    .replace(/[_\-./\\]/g, ' ')
    .replace(/\bxi\b/g, '11')
    .replace(/\bxii\b/g, '12')
    .replace(/\bx\b/g, '10')
    .replace(/\s+/g, '')
    .trim();
};

const classesMatch = (examTargetClass?: string, studentClassName?: string): boolean => {
  if (!examTargetClass || !examTargetClass.trim()) return true;
  const targetClean = examTargetClass.trim().toLowerCase();
  if (targetClean === 'semua kelas' || targetClean === 'umum') return true;
  if (!studentClassName) return false;
  const studClean = studentClassName.trim().toLowerCase();
  if (targetClean === studClean) return true;
  if (normalizeClassKey(examTargetClass) === normalizeClassKey(studentClassName)) return true;

  const targetWords = targetClean.split(/[\s_\-./\\]+/).filter(Boolean);
  const studWords = studClean.split(/[\s_\-./\\]+/).filter(Boolean);
  if (targetWords.length > 0 && studWords.length > 0) {
    return targetWords.every(tw => studWords.includes(tw)) && studWords.every(sw => targetWords.includes(sw));
  }
  return false;
};

const formatDateTime = (ts?: number): string => {
  if (!ts) return '-';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
};

export default function StudentPortal() {
  const { user, studentProfile, loginAsStudent, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [setting, setSetting] = useState<Setting | null>(null);

  // Determine active menu tab from pathname
  const activeTab: PortalTab = useMemo(() => {
    if (location.pathname.includes('/student/ujian')) return 'ujian';
    if (location.pathname.includes('/student/nilai')) return 'nilai';
    if (location.pathname.includes('/student/tata-tertib')) return 'tata-tertib';
    return 'dashboard';
  }, [location.pathname]);

  // History / Grades state
  const [rawHistorySessions, setRawHistorySessions] = useState<StudentSession[]>([]);
  const [historySessions, setHistorySessions] = useState<StudentSession[]>([]);
  const [examsMap, setExamsMap] = useState<Record<string, Exam>>({});
  const [subjectsMap, setSubjectsMap] = useState<Record<string, string>>({});
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [gradeSearch, setGradeSearch] = useState('');
  const [gradeStatusFilter, setGradeStatusFilter] = useState<'all' | 'Selesai' | 'Aktif' | 'Didiskualifikasi'>('all');
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<string[]>([]);
  const [confirmDeleteModal, setConfirmDeleteModal] = useState<{
    isOpen: boolean;
    items: StudentSession[];
  }>({ isOpen: false, items: [] });
  const [deletingHistory, setDeletingHistory] = useState(false);

  // Exam Token Lookup & Start state
  const [tokenInput, setTokenInput] = useState('');
  const [checkingToken, setCheckingToken] = useState(false);
  const [tokenError, setTokenError] = useState('');
  const [verifiedExam, setVerifiedExam] = useState<Exam | null>(null);
  const [verifiedSubjectName, setVerifiedSubjectName] = useState('');
  const [verifiedClassName, setVerifiedClassName] = useState('');
  const [verifiedExistingSession, setVerifiedExistingSession] = useState<(StudentSession & { id: string }) | null>(null);
  const [startingExam, setStartingExam] = useState(false);
  const [invitedExamInfo, setInvitedExamInfo] = useState<{ title: string; subjectName: string } | null>(null);

  // Allowed admin IDs for this student
  const allowedAdminIds = useMemo(() => {
    if (!studentProfile) return [];
    const ids = new Set<string>();
    if (studentProfile.adminId) ids.add(studentProfile.adminId);
    studentProfile.matchedProfiles?.forEach(p => {
      if (p.adminId) ids.add(p.adminId);
    });
    return Array.from(ids);
  }, [studentProfile]);

  // Redirect if not logged in as student with profile
  useEffect(() => {
    if (!studentProfile) {
      navigate('/', { replace: true });
    }
  }, [studentProfile, navigate]);

  // Load school setting once (quota-friendly)
  useEffect(() => {
    const adminId = studentProfile?.adminId;
    if (!adminId) return;
    getDoc(doc(db, 'settings', adminId))
      .then(snap => {
        if (snap.exists()) {
          setSetting(snap.data() as Setting);
        }
      })
      .catch(err => console.warn('Gagal memuat profil sekolah:', err));
  }, [studentProfile?.adminId]);

  // If student came from an exam invite link (?e=... or ?c=...)
  useEffect(() => {
    const inviteCode = searchParams.get('c') || searchParams.get('e');
    if (!inviteCode || !studentProfile) return;

    const loadInvite = async () => {
      try {
        const snap = await withFirestoreTimeout(
          getDocs(query(collection(db, 'exams'), where('isActive', '==', true))),
          8000
        );
        const found = snap.docs
          .map(d => ({ id: d.id, ...d.data() } as Exam))
          .find(ex => ex.id === inviteCode || ex.shortCode === inviteCode || ex.id?.substring(0, 6) === inviteCode);
        if (found) {
          let subName = '';
          if (found.subjectId) {
            const subSnap = await getDoc(doc(db, 'subjects', found.subjectId)).catch(() => null);
            if (subSnap && subSnap.exists()) {
              subName = (subSnap.data() as Subject).name || '';
            }
          }
          setInvitedExamInfo({ title: found.title, subjectName: subName });
        }
      } catch {
        // ignore optional invite banner failure
      }
    };
    loadInvite();
  }, [searchParams, studentProfile]);

  // Fetch Student Exam History & Grades cleanly (on-demand + initial load, no onSnapshot)
  const fetchStudentHistory = useCallback(async () => {
    if (!studentProfile) return;
    setLoadingHistory(true);
    setHistoryError('');
    try {
      const sessSnap = await withFirestoreTimeout(
        getDocs(query(collection(db, 'student_sessions'), where('studentName', '==', studentProfile.studentName))),
        12000,
        'Timeout memuat riwayat ujian.'
      );

      const rawList = sessSnap.docs
        .map(d => ({ ...d.data(), id: d.id } as StudentSession))
        .filter(s => {
          if (s.hiddenFromStudent || (s.status as string) === 'Arsip') return false;
          if (allowedAdminIds.length > 0 && s.adminId && !allowedAdminIds.includes(s.adminId)) {
            return false;
          }
          return true;
        });

      const deduped = deduplicateStudentSessions(rawList);
      deduped.sort((a, b) => (b.endTime || b.lastActivity || b.startTime || 0) - (a.endTime || a.lastActivity || a.startTime || 0));
      setRawHistorySessions(rawList);
      setHistorySessions(deduped);
      setSelectedHistoryIds([]);

      // Fetch unique exams & subjects referenced
      const uniqueExamIds = Array.from(new Set(deduped.map(s => s.examId).filter(Boolean)));
      const nextExamsMap: Record<string, Exam> = { ...examsMap };
      const missingExamIds = uniqueExamIds.filter(id => !nextExamsMap[id]);

      if (missingExamIds.length > 0) {
        const examSnaps = await Promise.all(
          missingExamIds.map(id => getDoc(doc(db, 'exams', id)).catch(() => null))
        );
        examSnaps.forEach(snap => {
          if (snap && snap.exists()) {
            nextExamsMap[snap.id] = { id: snap.id, ...snap.data() } as Exam;
          }
        });
        setExamsMap(nextExamsMap);
      }

      const uniqueSubjectIds = Array.from(
        new Set([
          ...deduped.map(s => s.subjectId).filter(Boolean),
          ...Object.values(nextExamsMap).map(ex => ex.subjectId).filter(Boolean),
        ])
      );
      const nextSubjectsMap: Record<string, string> = { ...subjectsMap };
      const missingSubIds = uniqueSubjectIds.filter(id => !nextSubjectsMap[id]);

      if (missingSubIds.length > 0) {
        const subSnaps = await Promise.all(
          missingSubIds.map(id => getDoc(doc(db, 'subjects', id)).catch(() => null))
        );
        subSnaps.forEach(snap => {
          if (snap && snap.exists()) {
            nextSubjectsMap[snap.id] = (snap.data() as Subject).name || 'Mata Pelajaran';
          }
        });
        setSubjectsMap(nextSubjectsMap);
      }
    } catch (err: any) {
      console.error('Gagal memuat riwayat ujian siswa:', err);
      setHistoryError(err?.message || 'Gagal memuat riwayat nilai. Silakan tekan Muat Ulang.');
    } finally {
      setLoadingHistory(false);
    }
  }, [studentProfile, allowedAdminIds]);

  useEffect(() => {
    if (studentProfile) {
      fetchStudentHistory();
    }
  }, [studentProfile?.studentName]);

  const isScorePublishedForSession = useCallback(
    (s: StudentSession): boolean => {
      const ex = examsMap[s.examId];
      if (ex) return ex.showScoreToStudent === true;
      if (s.showScoreToStudent !== undefined) return s.showScoreToStudent === true;
      return true;
    },
    [examsMap]
  );

  // Delete selected history from student's Daftar Nilai ONLY (teacher's data remains untouched)
  const handleDeleteStudentHistory = async () => {
    const itemsToHide = confirmDeleteModal.items;
    if (itemsToHide.length === 0) return;

    setDeletingHistory(true);
    setHistoryError('');
    try {
      const targetDocIds = new Set<string>();
      itemsToHide.forEach(item => {
        if (item.id) targetDocIds.add(item.id);
        rawHistorySessions.forEach(raw => {
          if (
            raw.id &&
            raw.examId === item.examId &&
            (!item.adminId || !raw.adminId || raw.adminId === item.adminId)
          ) {
            targetDocIds.add(raw.id);
          }
        });
      });

      await Promise.all(
        Array.from(targetDocIds).map(docId =>
          withFirestoreTimeout(
            updateDoc(doc(db, 'student_sessions', docId), { hiddenFromStudent: true }),
            8000,
            'Gagal menghapus riwayat ujian. Periksa koneksi Anda.'
          )
        )
      );

      setRawHistorySessions(prev => prev.filter(s => !s.id || !targetDocIds.has(s.id)));
      setHistorySessions(prev =>
        prev.filter(
          s =>
            (!s.id || !targetDocIds.has(s.id)) &&
            !itemsToHide.some(item => item.examId === s.examId && (!item.adminId || !s.adminId || item.adminId === s.adminId))
        )
      );
      setSelectedHistoryIds(prev => prev.filter(id => !targetDocIds.has(id)));
      setConfirmDeleteModal({ isOpen: false, items: [] });
    } catch (err: any) {
      console.error('Gagal menghapus riwayat ujian siswa:', err);
      setHistoryError(err?.message || 'Gagal menghapus riwayat ujian. Silakan coba lagi.');
      setConfirmDeleteModal({ isOpen: false, items: [] });
    } finally {
      setDeletingHistory(false);
    }
  };

  // Summary stats for Dashboard & Daftar Nilai
  const summaryStats = useMemo(() => {
    const completed = historySessions.filter(s => s.status === 'Selesai');
    const publishedScores = completed
      .filter(s => isScorePublishedForSession(s) && typeof s.score === 'number')
      .map(s => s.score as number);

    const avgScore =
      publishedScores.length > 0
        ? Number((publishedScores.reduce((acc, v) => acc + v, 0) / publishedScores.length).toFixed(1))
        : null;

    const highestScore =
      publishedScores.length > 0 ? Math.max(...publishedScores) : null;

    return {
      totalFollowed: historySessions.length,
      totalCompleted: completed.length,
      publishedCount: publishedScores.length,
      avgScore,
      highestScore,
    };
  }, [historySessions, examsMap]);

  // Filtered grade history list
  const filteredHistory = useMemo(() => {
    return historySessions.filter(s => {
      if (gradeStatusFilter !== 'all') {
        if (gradeStatusFilter === 'Aktif') {
          if (s.status !== 'Aktif' && s.status !== 'Tidak Fokus' && s.status !== 'Melanggar') return false;
        } else if (s.status !== gradeStatusFilter) {
          return false;
        }
      }
      if (gradeSearch.trim()) {
        const q = gradeSearch.trim().toLowerCase();
        const examTitle = (examsMap[s.examId]?.title || s.examTitle || '').toLowerCase();
        const subId = examsMap[s.examId]?.subjectId || s.subjectId;
        const subName = (subjectsMap[subId] || '').toLowerCase();
        if (!examTitle.includes(q) && !subName.includes(q)) return false;
      }
      return true;
    });
  }, [historySessions, gradeStatusFilter, gradeSearch, examsMap, subjectsMap]);

  // Verify Exam Token Handler
  const handleVerifyToken = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!studentProfile) return;

    const cleanToken = tokenInput.trim().toUpperCase();
    if (!cleanToken) {
      setTokenError('Masukkan token ujian terlebih dahulu.');
      setVerifiedExam(null);
      return;
    }

    setCheckingToken(true);
    setTokenError('');
    setVerifiedExam(null);
    setVerifiedExistingSession(null);

    try {
      // Targeted query first (reads at most 1-2 docs instead of all exams)
      const qExact = query(collection(db, 'exams'), where('activeToken', '==', cleanToken));
      const snap = await withFirestoreTimeout(getDocs(qExact), 10000, 'Timeout memeriksa token ujian.');

      let candidates = snap.docs
        .map(d => ({ id: d.id, ...d.data() } as Exam))
        .filter(ex => ex.isActive);

      // Fallback check against active exams if case mismatch occurred in DB
      if (candidates.length === 0) {
        const qActive = query(collection(db, 'exams'), where('isActive', '==', true));
        const activeSnap = await withFirestoreTimeout(getDocs(qActive), 10000);
        candidates = activeSnap.docs
          .map(d => ({ id: d.id, ...d.data() } as Exam))
          .filter(ex => (ex.activeToken || '').trim().toUpperCase() === cleanToken);
      }

      if (candidates.length === 0) {
        setTokenError('Token ujian tidak valid atau jadwal ujian belum diaktifkan oleh guru.');
        return;
      }

      // Filter by student's adminId(s) if available
      const adminMatched = allowedAdminIds.length > 0
        ? candidates.filter(ex => !ex.adminId || allowedAdminIds.includes(ex.adminId))
        : candidates;

      if (adminMatched.length === 0) {
        setTokenError('Token ujian tidak terdaftar untuk sekolah / kelas Anda.');
        return;
      }

      // Match class against student's registered class(es)
      const possibleClasses = studentProfile.matchedProfiles && studentProfile.matchedProfiles.length > 0
        ? studentProfile.matchedProfiles
        : [{ adminId: studentProfile.adminId, className: studentProfile.className, pin: studentProfile.pin, studentPhoto: studentProfile.studentPhoto }];

      let selectedExam: Exam | undefined;
      let resolvedClass = studentProfile.className;

      for (const ex of adminMatched) {
        const matchedProfile = possibleClasses.find(
          p => (!ex.adminId || !p.adminId || ex.adminId === p.adminId) && classesMatch(ex.targetClass, p.className)
        );
        if (matchedProfile) {
          selectedExam = ex;
          resolvedClass = matchedProfile.className;
          break;
        }
      }

      if (!selectedExam) {
        const targetNames = adminMatched.map(ex => ex.targetClass).filter(Boolean).join(', ');
        setTokenError(
          `Token ini ditujukan untuk kelas ${targetNames || 'lain'}, sedangkan Anda terdaftar di kelas ${studentProfile.className}.`
        );
        return;
      }

      // Resolve subject name
      let subName = 'Mata Pelajaran';
      if (selectedExam.subjectId) {
        if (subjectsMap[selectedExam.subjectId]) {
          subName = subjectsMap[selectedExam.subjectId];
        } else {
          const subSnap = await getDoc(doc(db, 'subjects', selectedExam.subjectId)).catch(() => null);
          if (subSnap && subSnap.exists()) {
            subName = (subSnap.data() as Subject).name || 'Mata Pelajaran';
            setSubjectsMap(prev => ({ ...prev, [selectedExam!.subjectId]: subName }));
          }
        }
      }

      // Check existing student_sessions for this student & exam
      const sessSnap = await withFirestoreTimeout(
        getDocs(query(collection(db, 'student_sessions'), where('examId', '==', selectedExam.id))),
        10000
      );
      const matchingDocs = sessSnap.docs.filter(d => {
        const dat = d.data() as StudentSession;
        return (
          (dat.studentName || '').trim().toUpperCase() === studentProfile.studentName.trim().toUpperCase() &&
          (!selectedExam!.adminId || !dat.adminId || dat.adminId === selectedExam!.adminId)
        );
      });

      let existingSess: (StudentSession & { id: string }) | null = null;
      if (matchingDocs.length > 0) {
        const visible = matchingDocs.filter(d => !(d.data() as StudentSession).hiddenFromMonitor);
        const pool = visible.length > 0 ? visible : matchingDocs;

        const finished = pool.find(d => (d.data() as StudentSession).status === 'Selesai');
        const disqualified = pool.find(d => (d.data() as StudentSession).status === 'Didiskualifikasi');
        if (finished) {
          existingSess = { ...(finished.data() as StudentSession), id: finished.id };
        } else if (disqualified) {
          existingSess = { ...(disqualified.data() as StudentSession), id: disqualified.id };
        } else {
          const sorted = [...pool].sort((a, b) => {
            const sa = a.data() as StudentSession;
            const sb = b.data() as StudentSession;
            return (sb.lastActivity || sb.startTime || 0) - (sa.lastActivity || sa.startTime || 0);
          });
          existingSess = { ...(sorted[0].data() as StudentSession), id: sorted[0].id };
        }
      }

      setVerifiedExam(selectedExam);
      setVerifiedSubjectName(subName);
      setVerifiedClassName(resolvedClass);
      setVerifiedExistingSession(existingSess);
    } catch (err: any) {
      console.error('Error checking exam token:', err);
      setTokenError(err?.message || 'Gagal memeriksa token ujian. Periksa koneksi internet Anda.');
    } finally {
      setCheckingToken(false);
    }
  };

  // Start or Resume Exam Handler
  const handleStartExam = async () => {
    if (!verifiedExam || !studentProfile) return;

    if (verifiedExistingSession?.status === 'Selesai') {
      setTokenError('Anda sudah menyelesaikan ujian ini sebelumnya.');
      return;
    }
    if (verifiedExistingSession?.status === 'Didiskualifikasi') {
      setTokenError('Akun Anda didiskualifikasi dari ujian ini. Hubungi pengawas untuk pemulihan akses.');
      return;
    }

    setStartingExam(true);
    setTokenError('');

    try {
      let currentDeviceId = localStorage.getItem('cbt_device_id');
      if (!currentDeviceId) {
        currentDeviceId = Math.random().toString(36).substring(2, 15);
        localStorage.setItem('cbt_device_id', currentDeviceId);
      }

      const isResume = !!verifiedExistingSession;

      if (isResume && verifiedExistingSession) {
        const isRestoredOrInactive =
          verifiedExistingSession.wasDisqualified ||
          !verifiedExistingSession.deviceId ||
          verifiedExistingSession.lastActivity === 0 ||
          Date.now() - verifiedExistingSession.lastActivity > 30000;

        if (
          !isRestoredOrInactive &&
          (verifiedExistingSession.status === 'Aktif' || verifiedExistingSession.status === 'Melanggar') &&
          verifiedExistingSession.deviceId &&
          verifiedExistingSession.deviceId !== currentDeviceId
        ) {
          setTokenError('Akun ujian Anda sedang aktif di perangkat atau browser lain.');
          setStartingExam(false);
          return;
        }
      }

      // Ensure auth UID exists
      const uid = user?.uid || (await loginAsStudent());
      const sessionDocId = isResume && verifiedExistingSession?.id
        ? verifiedExistingSession.id
        : `sess_${verifiedExam.id}_${uid}_${Date.now().toString(36)}`;

      // Time recovery for resume
      let resumeRemainingSecs: number | undefined;
      let resumeDurationMinutes = verifiedExam.duration;

      if (isResume && verifiedExistingSession) {
        if (typeof verifiedExistingSession.remainingSeconds === 'number' && verifiedExistingSession.remainingSeconds > 0) {
          resumeRemainingSecs = verifiedExistingSession.remainingSeconds;
        } else {
          try {
            const localSaved =
              localStorage.getItem(`cbt_remaining_time_${sessionDocId}_${verifiedExam.id}`) ||
              localStorage.getItem(`cbt_remaining_time_${uid}_${verifiedExam.id}`);
            if (localSaved) {
              const parsed = parseInt(localSaved, 10);
              if (!isNaN(parsed) && parsed > 0) {
                resumeRemainingSecs = parsed;
              }
            }
          } catch {}
        }

        if (resumeRemainingSecs !== undefined && resumeRemainingSecs > 0) {
          resumeDurationMinutes = resumeRemainingSecs / 60;
        } else if (verifiedExistingSession.duration) {
          const elapsedSecs = Math.floor((Date.now() - verifiedExistingSession.startTime) / 1000);
          const totalSecs = Math.round(verifiedExistingSession.duration * 60);
          resumeRemainingSecs = Math.max(0, totalSecs - elapsedSecs);
          resumeDurationMinutes = resumeRemainingSecs / 60;
        } else {
          resumeRemainingSecs = Math.round(verifiedExam.duration * 60);
          resumeDurationMinutes = verifiedExam.duration;
        }
      }

      // Determine packet assignment for new session
      let assignedPacket = verifiedExistingSession?.packetName || verifiedExam.packetName || '';
      if (!isResume && verifiedExam.isRandomPacket && Array.isArray(verifiedExam.packetNames) && verifiedExam.packetNames.length > 0) {
        const validPackets = verifiedExam.packetNames.map(p => p.trim()).filter(Boolean);
        if (validPackets.length > 0) {
          if (verifiedExam.packageDistributionMode === 'random') {
            assignedPacket = validPackets[Math.floor(Math.random() * validPackets.length)];
          } else {
            try {
              const snapExisting = await withFirestoreTimeout(
                getDocs(query(collection(db, 'student_sessions'), where('examId', '==', verifiedExam.id))),
                3500
              );
              const counts: Record<string, number> = {};
              validPackets.forEach(p => { counts[p] = 0; });
              snapExisting.docs.forEach(d => {
                const pkt = d.data().packetName;
                if (pkt && counts[pkt] !== undefined) counts[pkt]++;
              });
              let minCount = Infinity;
              let selectedPkt = validPackets[0];
              for (const p of validPackets) {
                if (counts[p] < minCount) {
                  minCount = counts[p];
                  selectedPkt = p;
                }
              }
              assignedPacket = selectedPkt;
            } catch {
              assignedPacket = validPackets[Math.floor(Math.random() * validPackets.length)];
            }
          }
        }
      }

      const matchedProfile = studentProfile.matchedProfiles?.find(
        p => (!verifiedExam.adminId || !p.adminId || p.adminId === verifiedExam.adminId) && classesMatch(verifiedExam.targetClass, p.className)
      );
      const resolvedPhoto = matchedProfile?.studentPhoto || studentProfile.studentPhoto || verifiedExistingSession?.studentPhoto;

      const rawSessionData = isResume && verifiedExistingSession
        ? {
            ...verifiedExistingSession,
            id: sessionDocId,
            status: 'Aktif' as const,
            lastActivity: Date.now(),
            startTime: Date.now(),
            duration: resumeDurationMinutes,
            remainingSeconds: resumeRemainingSecs,
            token: verifiedExam.activeToken,
            deviceId: currentDeviceId,
            examTitle: verifiedExistingSession.examTitle || verifiedExam.title,
            subjectName: verifiedExistingSession.subjectName || verifiedSubjectName,
            showScoreToStudent: verifiedExam.showScoreToStudent === true,
            packetName: verifiedExistingSession.packetName || assignedPacket || verifiedExam.packetName,
            studentPhoto: resolvedPhoto,
            hiddenFromMonitor: false,
            hiddenFromStudent: false,
          }
        : {
            id: sessionDocId,
            studentName: studentProfile.studentName,
            className: verifiedExam.targetClass || verifiedClassName || studentProfile.className,
            examId: verifiedExam.id!,
            subjectId: verifiedExam.subjectId,
            subjectName: verifiedSubjectName,
            packetName: assignedPacket,
            examTitle: verifiedExam.title,
            showScoreToStudent: verifiedExam.showScoreToStudent === true,
            duration: verifiedExam.duration,
            remainingSeconds: Math.round(verifiedExam.duration * 60),
            token: verifiedExam.activeToken,
            status: 'Aktif' as const,
            violationsCount: 0,
            lastActivity: Date.now(),
            startTime: Date.now(),
            adminId: verifiedExam.adminId || studentProfile.adminId,
            deviceId: currentDeviceId,
            studentPhoto: resolvedPhoto,
            hiddenFromStudent: false,
          };

      const sessionData: Record<string, any> = {};
      Object.keys(rawSessionData).forEach(key => {
        const val = (rawSessionData as any)[key];
        if (val !== undefined) {
          sessionData[key] = val;
        }
      });

      await withFirestoreTimeout(
        setDoc(doc(db, 'student_sessions', sessionDocId), sessionData, { merge: true }),
        6000,
        'Gagal terhubung ke server ujian. Periksa koneksi Anda.'
      );

      sessionStorage.setItem('just_logged_in_student', 'true');
      sessionStorage.setItem('cbt_active_session_id', sessionDocId);
      sessionStorage.setItem('cbt_active_session_data', JSON.stringify({ ...sessionData, id: sessionDocId }));
      if (resolvedPhoto) {
        sessionStorage.setItem('cbt_student_photo', resolvedPhoto);
      }

      navigate('/exam');
    } catch (err: any) {
      console.error('Gagal memulai ujian:', err);
      setTokenError(err?.message || 'Gagal memulai ujian. Silakan coba kembali.');
    } finally {
      setStartingExam(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/', { replace: true });
  };

  if (!studentProfile) {
    return null;
  }

  const menuItems = [
    { name: 'Dashboard', path: '/student', icon: LayoutDashboard },
    { name: 'Ujian', path: '/student/ujian', icon: FileText },
    { name: 'Daftar Nilai', path: '/student/nilai', icon: Award },
    { name: 'Tata Tertib', path: '/student/tata-tertib', icon: ShieldCheck },
  ];

  const pageTitleMap: Record<PortalTab, string> = {
    dashboard: 'Dashboard Peserta',
    ujian: 'Masuk Ruang Ujian',
    nilai: 'Daftar Nilai & Riwayat Ujian',
    'tata-tertib': 'Tata Tertib & Panduan Ujian',
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-slate-50 font-sans relative">
      {/* Mobile Drawer Sidebar */}
      {isMobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs transition-opacity duration-200"
            onClick={() => setIsMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-xs bg-slate-900 text-slate-300 flex flex-col h-full shadow-2xl z-50">
            <div className="p-4 flex items-center justify-between border-b border-slate-800 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 flex items-center justify-center shrink-0 overflow-hidden bg-white/10 rounded-xl p-1.5">
                  <img
                    src={setting?.schoolLogo || brandLogo}
                    alt={setting?.schoolName || 'Exam Pro Plus'}
                    className="w-full h-full object-contain"
                    referrerPolicy="no-referrer"
                  />
                </div>
                <span className="text-sm font-bold text-white tracking-wide uppercase truncate">
                  {setting?.schoolName || 'Exam Pro Plus'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileMenuOpen(false)}
                className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer shrink-0"
                aria-label="Tutup Menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1">
              <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold px-3 mb-2">
                Menu Murid
              </div>
              {menuItems.map(item => {
                const isActive =
                  (item.path === '/student' && activeTab === 'dashboard') ||
                  (item.path === '/student/ujian' && activeTab === 'ujian') ||
                  (item.path === '/student/nilai' && activeTab === 'nilai') ||
                  (item.path === '/student/tata-tertib' && activeTab === 'tata-tertib');
                const Icon = item.icon;
                return (
                  <Link
                    key={item.name}
                    to={item.path}
                    onClick={() => setIsMobileMenuOpen(false)}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                    <span>{item.name}</span>
                  </Link>
                );
              })}
            </nav>

            <div className="mt-auto p-4 border-t border-slate-800 shrink-0 bg-slate-800/30 space-y-3">
              <div className="px-1">
                <div className="text-sm font-semibold text-white truncate leading-tight">{studentProfile.studentName}</div>
                <div className="text-xs text-slate-400 truncate mt-0.5">{studentProfile.className}</div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-3 px-3 py-2 text-sm font-medium text-red-400 hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4 shrink-0" />
                <span>Keluar</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside className="w-64 bg-slate-900 text-slate-300 hidden lg:flex flex-col shrink-0">
        <div className="p-6 flex flex-col items-center text-center gap-3 border-b border-slate-800 shrink-0">
          <div className="w-14 h-14 flex items-center justify-center shrink-0 overflow-hidden bg-white/10 rounded-2xl p-2">
            <img
              src={setting?.schoolLogo || brandLogo}
              alt={setting?.schoolName || 'Exam Pro Plus'}
              className="w-full h-full object-contain"
              referrerPolicy="no-referrer"
            />
          </div>
          <h1 className="text-sm font-bold text-white tracking-wider leading-tight uppercase">
            {setting?.schoolName || 'Exam Pro Plus'}
          </h1>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold px-3 mb-2">
            Menu Utama
          </div>
          {menuItems.map(item => {
            const isActive =
              (item.path === '/student' && activeTab === 'dashboard') ||
              (item.path === '/student/ujian' && activeTab === 'ujian') ||
              (item.path === '/student/nilai' && activeTab === 'nilai') ||
              (item.path === '/student/tata-tertib' && activeTab === 'tata-tertib');
            const Icon = item.icon;
            return (
              <Link
                key={item.name}
                to={item.path}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                <span>{item.name}</span>
              </Link>
            );
          })}
        </nav>

        <div className="mt-auto p-4 border-t border-slate-800 shrink-0 bg-slate-800/30 space-y-3">
          <div className="px-1">
            <div className="text-sm font-semibold text-white truncate leading-tight">{studentProfile.studentName}</div>
            <div className="text-xs text-slate-400 truncate mt-0.5">{studentProfile.className}</div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3 py-2 text-sm font-medium text-red-400 hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>Keluar</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Bar (Responsive Mobile & Desktop) */}
        <header className="h-14 bg-white border-b border-slate-200 flex items-center justify-between px-4 sm:px-6 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-1.5 rounded-lg hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
              aria-label="Buka Menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-slate-500 min-w-0">
              <span className="hidden sm:inline font-medium text-slate-400 whitespace-nowrap">Portal Murid</span>
              <span className="hidden sm:inline text-slate-300">/</span>
              <h2 className="font-bold text-slate-900 truncate">{pageTitleMap[activeTab]}</h2>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden md:inline text-xs font-medium text-slate-500 truncate max-w-[240px]">
              {studentProfile.studentName} · {studentProfile.className}
            </span>
            {activeTab !== 'ujian' && activeTab !== 'dashboard' && (
              <Link
                to="/student/ujian"
                className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Masuk Ujian
              </Link>
            )}
          </div>
        </header>

        {/* Scrollable Workspace Area */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
          <div className="max-w-6xl mx-auto">
            {/* ==================== TAB: DASHBOARD ==================== */}
            {activeTab === 'dashboard' && (
              <div className="space-y-6">
                {/* Header Greeting */}
                <div className="bg-white border border-slate-200 rounded-xl p-6">
                  <div>
                    <p className="text-xs font-semibold text-slate-500">
                      Portal Peserta Ujian · {setting?.schoolName || 'Exam Pro Plus'}
                    </p>
                    <h3 className="text-xl sm:text-2xl font-bold text-slate-900 mt-1 text-balance">
                      Selamat Datang, {studentProfile.studentName}
                    </h3>
                    <p className="text-sm text-slate-600 mt-1">
                      Kelas {studentProfile.className}
                      {setting?.motivationText ? ` · ${setting.motivationText}` : ''}
                    </p>
                  </div>
                </div>

                {/* Main Split: Exam Card + Academic Summary */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Left: Kartu Ujian Murid (Matches Cetak Kartu Siswa) */}
                  <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h4 className="text-base font-bold text-slate-900">Kartu Ujian Murid</h4>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Sesuai format kartu resmi peserta ujian sekolah
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>Cetak Kartu</span>
                      </button>
                    </div>

                    <StudentExamCard
                      studentName={studentProfile.studentName}
                      className={studentProfile.className}
                      pin={studentProfile.pin}
                      studentPhoto={studentProfile.studentPhoto}
                      setting={setting}
                      showKop={true}
                    />
                  </div>

                  {/* Right: Ringkasan & Navigasi Cepat */}
                  <div className="lg:col-span-6 space-y-5">
                    <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
                      <h4 className="text-base font-bold text-slate-900 mb-4">Ringkasan Aktivitas Ujian</h4>
                      <div className="grid grid-cols-3 divide-x divide-slate-200 border border-slate-200 rounded-lg bg-slate-50/50">
                        <div className="p-4 text-center">
                          <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                            {loadingHistory ? '—' : summaryStats.totalFollowed}
                          </div>
                          <div className="text-xs text-slate-500 mt-1">Ujian Diikuti</div>
                        </div>
                        <div className="p-4 text-center">
                          <div className="text-2xl font-bold text-emerald-700 font-mono tabular-nums">
                            {loadingHistory ? '—' : summaryStats.totalCompleted}
                          </div>
                          <div className="text-xs text-slate-500 mt-1">Selesai</div>
                        </div>
                        <div className="p-4 text-center">
                          <div className="text-2xl font-bold text-blue-700 font-mono tabular-nums">
                            {loadingHistory
                              ? '—'
                              : summaryStats.avgScore !== null
                              ? summaryStats.avgScore.toFixed(1)
                              : '—'}
                          </div>
                          <div className="text-xs text-slate-500 mt-1">Rata-Rata Nilai</div>
                        </div>
                      </div>

                      <div className="mt-5 pt-5 border-t border-slate-100 space-y-3">
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">Langkah Sebelum Ujian</span>
                          <Link
                            to="/student/tata-tertib"
                            className="text-xs font-semibold text-blue-600 hover:underline whitespace-nowrap"
                          >
                            Baca Tata Tertib
                          </Link>
                        </div>
                        <ol className="text-xs text-slate-600 space-y-2 list-decimal list-inside leading-relaxed">
                          <li>Siapkan token ujian yang dibagikan oleh pengawas atau guru.</li>
                          <li>Buka menu <strong>Ujian</strong> dan masukkan token untuk memeriksa jadwal.</li>
                          <li>Pastikan informasi mata pelajaran sesuai sebelum menekan mulai.</li>
                          <li>Pantau hasil ujian Anda pada menu <strong>Daftar Nilai</strong>.</li>
                        </ol>
                      </div>
                    </div>

                    {/* Recent Exam Results Preview */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
                      <div className="flex items-center justify-between mb-3">
                        <h4 className="text-base font-bold text-slate-900">Riwayat Ujian Terakhir</h4>
                        <Link
                          to="/student/nilai"
                          className="text-xs font-semibold text-blue-600 hover:underline whitespace-nowrap"
                        >
                          Lihat Semua
                        </Link>
                      </div>

                      {loadingHistory ? (
                        <div className="py-6 flex items-center justify-center text-slate-400 text-xs gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Memuat riwayat...</span>
                        </div>
                      ) : historySessions.length === 0 ? (
                        <p className="text-xs text-slate-500 py-4">
                          Belum ada riwayat ujian tercatat. Masuk ke menu Ujian untuk memulai.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {historySessions.slice(0, 3).map(s => {
                            const ex = examsMap[s.examId];
                            const subName = subjectsMap[ex?.subjectId || s.subjectId] || s.subjectName || 'Mata Pelajaran';
                            const canShowScore = isScorePublishedForSession(s) && s.status === 'Selesai' && typeof s.score === 'number';
                            return (
                              <div key={s.id} className="py-3 flex items-center justify-between gap-4">
                                <div className="min-w-0">
                                  <div className="text-sm font-semibold text-slate-900 truncate">
                                    {ex?.title || s.examTitle || 'Ujian'}
                                  </div>
                                  <div className="text-xs text-slate-500 truncate mt-0.5">
                                    {subName} · {formatDateTime(s.endTime || s.startTime)}
                                  </div>
                                </div>
                                <div className="text-right shrink-0">
                                  {canShowScore ? (
                                    <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                                      {Number(s.score).toFixed(1)}
                                    </span>
                                  ) : (
                                    <span className="text-xs font-medium text-slate-500">
                                      {s.status === 'Selesai' ? 'Terkumpul' : s.status}
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ==================== TAB: UJIAN ==================== */}
            {activeTab === 'ujian' && (
              <div className="max-w-3xl mx-auto space-y-6">
                {invitedExamInfo && (
                  <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-xs font-semibold text-blue-700">Undangan Ujian Aktif</p>
                      <p className="text-sm font-bold text-slate-900 mt-0.5">
                        {invitedExamInfo.title}
                        {invitedExamInfo.subjectName ? ` · ${invitedExamInfo.subjectName}` : ''}
                      </p>
                    </div>
                  </div>
                )}

                {/* Token Verification Box */}
                <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
                  <h3 className="text-lg font-bold text-slate-900">Masukkan Token Ujian</h3>
                  <p className="text-sm text-slate-600 mt-1">
                    Ketik 6 digit token ujian yang diberikan pengawas untuk menampilkan detail ujian yang akan dikerjakan.
                  </p>

                  <form onSubmit={handleVerifyToken} className="mt-5 flex flex-col sm:flex-row gap-3">
                    <div className="relative flex-1">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={tokenInput}
                        onChange={e => {
                          setTokenInput(e.target.value.toUpperCase());
                          setTokenError('');
                        }}
                        placeholder="CONTOH: AB12CD"
                        maxLength={6}
                        autoComplete="off"
                        className="w-full pl-10 pr-4 py-3 bg-slate-50 border border-slate-300 rounded-lg font-mono text-base font-bold uppercase tracking-widest text-slate-900 focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={checkingToken || !tokenInput.trim()}
                      className="px-6 py-3 bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {checkingToken ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Memeriksa...</span>
                        </>
                      ) : (
                        <>
                          <Search className="w-4 h-4" />
                          <span>Cek Token Ujian</span>
                        </>
                      )}
                    </button>
                  </form>

                  {tokenError && (
                    <div className="mt-4 p-3.5 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span className="font-medium">{tokenError}</span>
                    </div>
                  )}
                </div>

                {/* Exam Info Card (Rendered after valid token entered) */}
                {verifiedExam && (
                  <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-5 border-b border-slate-200">
                      <div>
                        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          <span>Token Terverifikasi · Ujian Aktif</span>
                        </div>
                        <h4 className="text-xl font-bold text-slate-900 mt-1.5">{verifiedExam.title}</h4>
                        <p className="text-sm text-slate-600 mt-0.5">
                          {verifiedSubjectName} · Kelas {verifiedExam.targetClass || verifiedClassName}
                        </p>
                      </div>
                      <div className="text-left sm:text-right shrink-0">
                        <div className="text-xs text-slate-500">Token Aktif</div>
                        <div className="font-mono text-base font-bold text-slate-900 tracking-widest mt-0.5">
                          {verifiedExam.activeToken}
                        </div>
                      </div>
                    </div>

                    {/* Structured Exam Metadata Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
                        <div className="text-xs text-slate-500 flex items-center gap-1.5">
                          <BookOpen className="w-3.5 h-3.5 text-slate-400" />
                          <span>Mata Pelajaran</span>
                        </div>
                        <div className="font-semibold text-slate-900 mt-1 truncate" title={verifiedSubjectName}>
                          {verifiedSubjectName}
                        </div>
                      </div>
                      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
                        <div className="text-xs text-slate-500 flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-slate-400" />
                          <span>Durasi Ujian</span>
                        </div>
                        <div className="font-semibold text-slate-900 mt-1 font-mono tabular-nums">
                          {verifiedExam.duration} Menit
                        </div>
                      </div>
                      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
                        <div className="text-xs text-slate-500 flex items-center gap-1.5">
                          <ListChecks className="w-3.5 h-3.5 text-slate-400" />
                          <span>Jumlah Soal</span>
                        </div>
                        <div className="font-semibold text-slate-900 mt-1 font-mono tabular-nums">
                          {verifiedExam.questionCount ? `${verifiedExam.questionCount} Soal` : 'Sesuai Paket'}
                        </div>
                      </div>
                      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
                        <div className="text-xs text-slate-500 flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-slate-400" />
                          <span>Jadwal</span>
                        </div>
                        <div className="font-semibold text-slate-900 mt-1 truncate">
                          {verifiedExam.date || 'Hari Ini'}
                          {verifiedExam.startTime ? ` (${verifiedExam.startTime})` : ''}
                        </div>
                      </div>
                    </div>

                    {/* Student Session Status & Action */}
                    <div className="pt-2">
                      {verifiedExistingSession?.status === 'Selesai' ? (
                        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                          <div className="flex items-start gap-2.5 text-emerald-800">
                            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
                            <div>
                              <div className="text-sm font-bold">Ujian Ini Sudah Diselesaikan</div>
                              <p className="text-xs text-emerald-700 mt-0.5">
                                Jawaban Anda telah tersimpan pada {formatDateTime(verifiedExistingSession.endTime)}.
                              </p>
                            </div>
                          </div>
                          <Link
                            to="/student/nilai"
                            className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold rounded-lg transition-colors whitespace-nowrap shrink-0 text-center"
                          >
                            Lihat Daftar Nilai
                          </Link>
                        </div>
                      ) : verifiedExistingSession?.status === 'Didiskualifikasi' ? (
                        <div className="p-4 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2.5 text-red-800">
                          <Ban className="w-5 h-5 shrink-0 mt-0.5" />
                          <div>
                            <div className="text-sm font-bold">Sesi Ujian Didiskualifikasi</div>
                            <p className="text-xs text-red-700 mt-0.5">
                              Sesi Anda telah dihentikan. Hubungi pengawas ujian apabila diperlukan pemulihan akses.
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-slate-100">
                          <div className="text-xs text-slate-600 space-y-0.5">
                            <p className="font-semibold text-slate-800">
                              Peserta: {studentProfile.studentName} ({verifiedClassName})
                            </p>
                            {verifiedExistingSession ? (
                              <p className="text-amber-700 font-medium">
                                Sesi sebelumnya ditemukan — Anda dapat melanjutkan pengerjaan terakhir.
                              </p>
                            ) : (
                              <p>Waktu akan berjalan otomatis setelah Anda menekan tombol di samping.</p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={handleStartExam}
                            disabled={startingExam}
                            className="px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold rounded-lg transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            {startingExam ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                <span>Menyiapkan Soal...</span>
                              </>
                            ) : (
                              <>
                                <Play className="w-4 h-4" />
                                <span>{verifiedExistingSession ? 'Lanjutkan Ujian' : 'Mulai Kerjakan Ujian'}</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ==================== TAB: DAFTAR NILAI ==================== */}
            {activeTab === 'nilai' && (
              <div className="space-y-6">
                {/* Summary Strip */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
                    <div>
                      <h3 className="text-lg font-bold text-slate-900">Riwayat Ujian & Daftar Nilai</h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {studentProfile.studentName} · Kelas {studentProfile.className}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={fetchStudentHistory}
                      disabled={loadingHistory}
                      className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0 self-start sm:self-auto"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingHistory ? 'animate-spin' : ''}`} />
                      <span>Muat Ulang</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-5">
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                      <div className="text-xs text-slate-500">Total Ujian Diikuti</div>
                      <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                        {summaryStats.totalFollowed}
                      </div>
                    </div>
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                      <div className="text-xs text-slate-500">Ujian Diselesaikan</div>
                      <div className="text-2xl font-bold text-emerald-700 font-mono tabular-nums mt-1">
                        {summaryStats.totalCompleted}
                      </div>
                    </div>
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                      <div className="text-xs text-slate-500">Rata-Rata Nilai Terpublikasi</div>
                      <div className="text-2xl font-bold text-blue-700 font-mono tabular-nums mt-1">
                        {summaryStats.avgScore !== null ? summaryStats.avgScore.toFixed(1) : '—'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Filters & Table */}
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="relative flex-1 max-w-sm">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={gradeSearch}
                        onChange={e => setGradeSearch(e.target.value)}
                        placeholder="Cari nama ujian atau mata pelajaran..."
                        className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg outline-none focus:bg-white focus:border-blue-500"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {selectedHistoryIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const items = filteredHistory.filter(s => s.id && selectedHistoryIds.includes(s.id));
                            if (items.length > 0) {
                              setConfirmDeleteModal({ isOpen: true, items });
                            }
                          }}
                          className="px-3.5 py-2 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Hapus Terpilih ({selectedHistoryIds.length})</span>
                        </button>
                      )}

                      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                        {[
                          { id: 'all', label: 'Semua' },
                          { id: 'Selesai', label: 'Selesai' },
                          { id: 'Aktif', label: 'Berjalan' },
                          { id: 'Didiskualifikasi', label: 'Diskualifikasi' },
                        ].map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setGradeStatusFilter(opt.id as any)}
                            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                              gradeStatusFilter === opt.id
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {historyError && (
                    <div className="m-4 p-3.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{historyError}</span>
                    </div>
                  )}

                  {loadingHistory ? (
                    <div className="p-12 flex flex-col items-center justify-center text-slate-400 gap-2">
                      <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                      <span className="text-xs font-medium">Memuat daftar nilai...</span>
                    </div>
                  ) : filteredHistory.length === 0 ? (
                    <div className="p-12 text-center space-y-3">
                      <p className="text-sm font-semibold text-slate-700">Belum Ada Data Ujian</p>
                      <p className="text-xs text-slate-500 max-w-md mx-auto">
                        Riwayat ujian yang telah Anda ikuti atau selesaikan akan tampil di sini secara otomatis.
                      </p>
                      <Link
                        to="/student/ujian"
                        className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg transition-colors"
                      >
                        <span>Masuk ke Menu Ujian</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                            <th className="py-3 pl-4 pr-2 w-10 text-center">
                              <input
                                type="checkbox"
                                aria-label="Pilih semua riwayat ujian"
                                checked={
                                  filteredHistory.length > 0 &&
                                  filteredHistory.every(s => s.id && selectedHistoryIds.includes(s.id))
                                }
                                onChange={e => {
                                  if (e.target.checked) {
                                    setSelectedHistoryIds(filteredHistory.map(s => s.id).filter(Boolean) as string[]);
                                  } else {
                                    setSelectedHistoryIds([]);
                                  }
                                }}
                                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer align-middle"
                              />
                            </th>
                            <th className="py-3 px-3 w-12 text-center">No</th>
                            <th className="py-3 px-4">Nama Ujian & Mata Pelajaran</th>
                            <th className="py-3 px-4 whitespace-nowrap">Waktu Pengerjaan</th>
                            <th className="py-3 px-4 text-center whitespace-nowrap">Soal Terjawab</th>
                            <th className="py-3 px-4 whitespace-nowrap">Status</th>
                            <th className="py-3 px-4 text-right whitespace-nowrap">Nilai Akhir</th>
                            <th className="py-3 px-4 text-center whitespace-nowrap">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-sm">
                          {filteredHistory.map((s, idx) => {
                            const ex = examsMap[s.examId];
                            const examTitle = ex?.title || s.examTitle || 'Ujian';
                            const subName = subjectsMap[ex?.subjectId || s.subjectId] || s.subjectName || 'Mata Pelajaran';
                            const answeredCount = s.answers ? Object.keys(s.answers).length : 0;
                            const totalQ = ex?.questionCount || 0;
                            const isFinished = s.status === 'Selesai';
                            const isDisqualified = s.status === 'Didiskualifikasi';
                            const isPublished = isScorePublishedForSession(s);
                            const canShowScore = isFinished && isPublished && typeof s.score === 'number';
                            const isSelected = !!(s.id && selectedHistoryIds.includes(s.id));

                            return (
                              <tr key={s.id || idx} className={`transition-colors ${isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50/80'}`}>
                                <td className="py-3.5 pl-4 pr-2 text-center">
                                  <input
                                    type="checkbox"
                                    aria-label={`Pilih ${examTitle}`}
                                    checked={isSelected}
                                    onChange={e => {
                                      if (!s.id) return;
                                      if (e.target.checked) {
                                        setSelectedHistoryIds(prev => (prev.includes(s.id!) ? prev : [...prev, s.id!]));
                                      } else {
                                        setSelectedHistoryIds(prev => prev.filter(id => id !== s.id));
                                      }
                                    }}
                                    className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer align-middle"
                                  />
                                </td>
                                <td className="py-3.5 px-3 text-center text-xs font-mono text-slate-400 tabular-nums">
                                  {idx + 1}
                                </td>
                                <td className="py-3.5 px-4">
                                  <div className="font-semibold text-slate-900">{examTitle}</div>
                                  <div className="text-xs text-slate-500 mt-0.5">
                                    {subName}
                                    {s.packetName ? ` · Paket ${s.packetName}` : ''}
                                  </div>
                                </td>
                                <td className="py-3.5 px-4 text-xs text-slate-600 font-mono tabular-nums whitespace-nowrap">
                                  {formatDateTime(s.endTime || s.startTime)}
                                </td>
                                <td className="py-3.5 px-4 text-center text-xs font-mono text-slate-700 tabular-nums whitespace-nowrap">
                                  {totalQ > 0 ? `${answeredCount} / ${totalQ}` : `${answeredCount} Soal`}
                                </td>
                                <td className="py-3.5 px-4 whitespace-nowrap">
                                  {isFinished ? (
                                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                      <span>Selesai</span>
                                    </span>
                                  ) : isDisqualified ? (
                                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
                                      <Ban className="w-3.5 h-3.5 shrink-0" />
                                      <span>Diskualifikasi</span>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                                      <Clock className="w-3.5 h-3.5 shrink-0" />
                                      <span>Sedang Berjalan</span>
                                    </span>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 text-right whitespace-nowrap">
                                  {canShowScore ? (
                                    <div>
                                      <div className="font-mono text-base font-bold text-slate-900 tabular-nums">
                                        {Number(s.score).toFixed(1)}
                                      </div>
                                      {typeof s.correctCount === 'number' && typeof s.wrongCount === 'number' && (
                                        <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                                          Benar {s.correctCount} · Salah {s.wrongCount}
                                        </div>
                                      )}
                                    </div>
                                  ) : isFinished ? (
                                    <span className="text-xs text-slate-500">
                                      {!isPublished ? 'Menunggu Rilis Guru' : typeof s.score === 'number' ? Number(s.score).toFixed(1) : 'Terkumpul'}
                                    </span>
                                  ) : (
                                    <span className="text-xs font-mono text-slate-400">—</span>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteModal({ isOpen: true, items: [s] })}
                                    title="Hapus Riwayat Ujian"
                                    aria-label={`Hapus riwayat ${examTitle}`}
                                    className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ==================== TAB: TATA TERTIB ==================== */}
            {activeTab === 'tata-tertib' && (
              <div className="max-w-3xl mx-auto bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Tata Tertib & Panduan Pengerjaan Ujian</h3>
                  <p className="text-sm text-slate-600 mt-1">
                    Pahami ketentuan berikut sebelum memasukkan token dan memulai sesi ujian.
                  </p>
                </div>

                <div className="divide-y divide-slate-100 border-t border-slate-200">
                  <div className="py-4 flex items-start gap-3.5">
                    <Maximize className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">Mode Layar Penuh Wajib</h4>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        Saat ujian dimulai, browser akan masuk ke mode layar penuh. Dilarang keluar dari layar penuh selama ujian berlangsung.
                      </p>
                    </div>
                  </div>
                  <div className="py-4 flex items-start gap-3.5">
                    <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">
                        Larangan Pindah Tab & Batas Pelanggaran
                      </h4>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        Sistem mencatat aktivitas perpindahan tab, membuka aplikasi lain, copy-paste, dan shortcut terlarang. Sesi ujian akan dihentikan otomatis jika melampaui batas toleransi yang ditetapkan pengajar.
                      </p>
                    </div>
                  </div>
                  <div className="py-4 flex items-start gap-3.5">
                    <Wifi className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">Penyimpanan Otomatis & Koneksi</h4>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        Setiap jawaban tersimpan otomatis di perangkat dan server. Jika terjadi gangguan internet, jangan panik — periksa koneksi Anda lalu tekan tombol Kirim / Lanjutkan kembali.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="pt-2 flex justify-end">
                  <Link
                    to="/student/ujian"
                    className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg transition-colors inline-flex items-center gap-2"
                  >
                    <span>Lanjut ke Menu Ujian</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Delete Confirmation Modal for Daftar Nilai */}
      {confirmDeleteModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-base font-bold text-slate-900">
                  Hapus Riwayat Ujian
                </h4>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  {confirmDeleteModal.items.length === 1 ? (
                    <>
                      Apakah Anda yakin ingin menghapus riwayat ujian{' '}
                      <strong className="text-slate-900">
                        {examsMap[confirmDeleteModal.items[0].examId]?.title ||
                          confirmDeleteModal.items[0].examTitle ||
                          'Ujian'}
                      </strong>{' '}
                      dari daftar nilai Anda?
                    </>
                  ) : (
                    <>
                      Apakah Anda yakin ingin menghapus{' '}
                      <strong className="text-slate-900">
                        {confirmDeleteModal.items.length} riwayat ujian
                      </strong>{' '}
                      terpilih dari daftar nilai Anda?
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={deletingHistory}
                onClick={() => setConfirmDeleteModal({ isOpen: false, items: [] })}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deletingHistory}
                onClick={handleDeleteStudentHistory}
                className="px-4 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deletingHistory ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Menghapus...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Print Portal for Single Student Exam Card */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div id="single-student-card-print-portal" className="hidden print:block">
            <style>{`
              @media screen {
                #single-student-card-print-portal { display: none !important; }
              }
              @media print {
                #root { display: none !important; }
                body > *:not(#single-student-card-print-portal) { display: none !important; }
                html, body {
                  margin: 0 !important;
                  padding: 0 !important;
                  background: #ffffff !important;
                  color: #000000 !important;
                }
                @page {
                  size: A4 portrait;
                  margin: 15mm;
                }
                #single-student-card-print-portal {
                  display: block !important;
                  max-width: 105mm;
                  margin: 0 auto !important;
                }
              }
            `}</style>
            <StudentExamCard
              studentName={studentProfile.studentName}
              className={studentProfile.className}
              pin={studentProfile.pin}
              studentPhoto={studentProfile.studentPhoto}
              setting={setting}
              showKop={true}
            />
          </div>,
          document.body
        )}
    </div>
  );
}
