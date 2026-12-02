import React, { useState, useEffect, useRef, useCallback } from 'react';
import { db, handleFirestoreError, OperationType, auth, withFirestoreTimeout } from '../../lib/firebase';
import { doc, getDoc, updateDoc, setDoc, collection, query, where, getDocs, addDoc, onSnapshot } from 'firebase/firestore';
import { StudentSession, Exam, Question, Setting, Violation, AudioItem, StudentRecord } from '../../types';
import { useAuth } from '../../contexts/AuthContext';
import { StudentCardPhoto } from '../../components/StudentCardPhoto';
import { getStudentName, getStudentPhoto } from '../../utils/studentUtils';
import { ShieldAlert, Maximize, Clock, Save, AlertTriangle, LogOut, Loader2, Wifi, WifiOff, Play, Check, Volume2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useNavigate } from 'react-router-dom';
import { formatHTML, calculateSmartPoints, calculatePgkPoints } from '../../utils/textFormat';
import { calculateSessionScore } from '../../utils/sessionUtils';
import { getAudioSourceUrls, formatAudioSrc } from '../../lib/audioUtils';
import { renderMathInContainers } from '../../utils/mathRenderer';
import katex from 'katex';
import 'katex/dist/katex.min.css';

const isOptionEmpty = (val: string | undefined | null): boolean => {
  if (!val) return true;
  const str = String(val).trim();
  if (/<(img|audio|video|iframe|svg|math)/i.test(str)) {
    return false;
  }
  const plainText = str.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, '').trim();
  return plainText === '';
};

const CustomAudioPlayer = ({ audioItem, hasPlayedAudio, setHasPlayedAudio }: { audioItem: AudioItem, hasPlayedAudio: boolean, setHasPlayedAudio: (val: boolean) => void }) => {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentSrcIdx, setCurrentSrcIdx] = useState(0);

  const rawData = audioItem.audioData || audioItem.driveUrl || (audioItem as any).data;
  const sources = getAudioSourceUrls(rawData);
  const isOneTime = audioItem.allowRepeat === 'Tidak';

  const handleAudioError = () => {
    if (currentSrcIdx < sources.length - 1) {
      const nextIdx = currentSrcIdx + 1;
      setCurrentSrcIdx(nextIdx);
      if (audioRef.current) {
        audioRef.current.src = sources[nextIdx];
        if (isPlaying) {
          audioRef.current.play().catch(() => {});
        }
      }
    }
  };

  if (!isOneTime) {
    return (
      <div className="w-full" onContextMenu={(e) => e.preventDefault()}>
        <audio 
          controls
          controlsList="nodownload noplaybackrate"
          src={sources[currentSrcIdx] || sources[0]}
          onError={handleAudioError}
          className="w-full h-10 accent-blue-600 outline-none"
        >
          {sources.map((src, i) => (
            <source key={i} src={src} />
          ))}
          Browser Anda tidak mendukung elemen pemutar audio.
        </audio>
      </div>
    );
  }

  const handlePlayOneTime = () => {
    if (!hasPlayedAudio && !isPlaying && audioRef.current) {
      audioRef.current.play().catch(e => {
        console.warn(`Play failed for source index ${currentSrcIdx}:`, e);
        if (currentSrcIdx < sources.length - 1) {
          const nextIdx = currentSrcIdx + 1;
          setCurrentSrcIdx(nextIdx);
          if (audioRef.current) {
            audioRef.current.src = sources[nextIdx];
            audioRef.current.play().catch(err => console.error("Fallback play failed:", err));
          }
        }
      });
    }
  };

  return (
    <div onContextMenu={(e) => e.preventDefault()}>
      <audio 
        ref={audioRef}
        src={sources[currentSrcIdx] || sources[0]}
        className="hidden"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onError={handleAudioError}
        onTimeUpdate={(e) => {
           const el = e.currentTarget;
           if (el.duration) {
             setProgress((el.currentTime / el.duration) * 100);
           }
        }}
        onEnded={() => {
           setIsPlaying(false);
           setHasPlayedAudio(true);
           setProgress(100);
        }}
      />
      <div className="flex items-center gap-4 bg-white p-3 rounded-xl border border-blue-100 shadow-sm">
        <button 
          onClick={handlePlayOneTime}
          disabled={hasPlayedAudio || isPlaying}
          className={`shrink-0 w-12 h-12 rounded-full flex items-center justify-center ${hasPlayedAudio ? 'bg-slate-100 text-slate-400' : isPlaying ? 'bg-blue-100 text-blue-500' : 'bg-blue-600 text-white hover:bg-blue-700 hover:shadow-md'} transition-all`}
        >
           {hasPlayedAudio ? <Check className="w-5 h-5" /> : isPlaying ? <Volume2 className="w-5 h-5 animate-pulse" /> : <Play className="w-5 h-5 ml-1" />}
        </button>
        <div className="flex-1 flex flex-col gap-1.5">
          <div className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">
            {hasPlayedAudio ? 'Audio Selesai Diputar' : isPlaying ? 'Memutar Audio...' : 'Putar Audio (Sekali Putar)'}
          </div>
          <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
             <div className="h-full bg-blue-500 transition-all duration-200" style={{ width: `${progress}%` }} />
          </div>
        </div>
      </div>
    </div>
  );
};

export default function StudentExam() {
  const { user, studentProfile, logout } = useAuth();
  const navigate = useNavigate();

  const getActiveSessionDocId = useCallback((): string | undefined => {
    try {
      return sessionRef.current?.id || sessionStorage.getItem('cbt_active_session_id') || user?.uid;
    } catch {
      return sessionRef.current?.id || user?.uid;
    }
  }, [user?.uid]);

  const [session, setSession] = useState<StudentSession | null>(null);
  const [studentPhoto, setStudentPhoto] = useState<string | undefined>(
    sessionStorage.getItem('cbt_student_photo') || undefined
  );
  const [exam, setExam] = useState<Exam | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [settings, setSettings] = useState<Setting | null>(null);
  const [loadError, setLoadError] = useState('');
  const [subjectName, setSubjectName] = useState('');
  const [audioItem, setAudioItem] = useState<AudioItem | null>(null);
  const [hasPlayedAudio, setHasPlayedAudio] = useState(false);
  
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  
  const [timeLeft, setTimeLeft] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [warningMessage, setWarningMessage] = useState('');
  const [currentTime, setCurrentTime] = useState(new Date());
  const [acknowledgedWarningTime, setAcknowledgedWarningTime] = useState<number>(0);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isSubmittingOrFinished, setIsSubmittingOrFinished] = useState(false);
  const [isSavingSubmission, setIsSavingSubmission] = useState(false);
  const [showSubmitErrorModal, setShowSubmitErrorModal] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);
  
  const containerRef = useRef<HTMLDivElement>(null);
  const mainContentRef = useRef<HTMLDivElement>(null);

  // References to completely mitigate React stale closures on asynchronous timers/listeners
  const lastProcessedAdjustedAt = useRef<number | null>(null);
  const answersRef = useRef<Record<string, string>>({});
  const sessionRef = useRef<StudentSession | null>(null);
  const examRef = useRef<Exam | null>(null);
  const questionsRef = useRef<Question[]>([]);
  const isSubmittingOrFinishedRef = useRef(false);
  const answerDebounceTimerRef = useRef<any>(null);

  // Security & entry grace period tracking (to prevent browser popups like "Save password" from triggering violations)
  const initialPageMountTime = useRef<number>(Date.now());
  const hasEnteredFullscreenOnceRef = useRef<boolean>(false);
  const isFullscreenRef = useRef<boolean>(false);
  const isViolationActiveRef = useRef<boolean>(false);

  useEffect(() => {
    isFullscreenRef.current = isFullscreen;
    if (isFullscreen) {
      hasEnteredFullscreenOnceRef.current = true;
    }
  }, [isFullscreen]);

  // Synchronize state values directly into references
  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    examRef.current = exam;
  }, [exam]);

  useEffect(() => {
    questionsRef.current = questions;
  }, [questions]);

  useEffect(() => {
    isSubmittingOrFinishedRef.current = isSubmittingOrFinished;
  }, [isSubmittingOrFinished]);

  // Disable Google Translate and other translation extensions dynamically
  useEffect(() => {
    document.body.setAttribute('translate', 'no');
    document.body.classList.add('notranslate');
    
    const meta = document.createElement('meta');
    meta.name = 'google';
    meta.content = 'notranslate';
    document.head.appendChild(meta);

    return () => {
      document.body.removeAttribute('translate');
      document.body.classList.remove('notranslate');
      if (document.head.contains(meta)) {
        document.head.removeChild(meta);
      }
    };
  }, []);

  // Submit Exam Function (Declared Early for full accessibility and auto-timeouts)
  const submitExam = useCallback(async (forceSubmit = false) => {
    const sessionVal = sessionRef.current;
    const examVal = examRef.current;
    const isSubmittingOrFinishedVal = isSubmittingOrFinishedRef.current;
    const questionsVal = questionsRef.current;
    const answersVal = answersRef.current;

    if (!sessionVal || !examVal) {
      console.warn("Cannot submit exam: missing session or exam data");
      return;
    }

    // If already finished and not retrying, return
    if (sessionVal.status === 'Selesai' && !forceSubmit) return;

    // Prevent duplicate background submissions if already in progress and not forced by user click
    if (!forceSubmit && isSubmittingOrFinishedVal) return;
    
    // Set submitting flag immediately
    setIsSubmittingOrFinished(true);
    isSubmittingOrFinishedRef.current = true;

    // Clear any pending answer debounce timers
    if (answerDebounceTimerRef.current) {
      clearTimeout(answerDebounceTimerRef.current);
      answerDebounceTimerRef.current = null;
    }
    
    const totalQuestions = questionsVal.length;
    if (totalQuestions === 0) {
      alert('Tidak ada soal dalam ujian ini. Silakan hubungi pengawas.');
      setIsSubmittingOrFinished(false);
      isSubmittingOrFinishedRef.current = false;
      return;
    }

    // Clean & sanitize answersVal (prevent any undefined or null keys from crashing Firestore setDoc/updateDoc)
    const cleanAnswers: Record<string, string> = {};
    if (answersVal && typeof answersVal === 'object') {
      Object.keys(answersVal).forEach(k => {
        if (answersVal[k] !== undefined && answersVal[k] !== null) {
          cleanAnswers[k] = String(answersVal[k]);
        }
      });
    }

    // Backup answers locally FIRST for zero data loss guarantee
    if (examVal.id && user?.uid) {
      try {
        localStorage.setItem(`cbt_answers_${user.uid}_${examVal.id}`, JSON.stringify(cleanAnswers));
      } catch (e) {}
    }

    // Calculate weight-based score using shared calculateSessionScore
    const { score, correctCount, wrongCount } = calculateSessionScore(cleanAnswers, questionsVal);

    const withStrictTimeout = async <T,>(promise: Promise<T>, ms: number, errorMsg: string): Promise<T> => {
      let timer: any;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(errorMsg)), ms);
      });
      try {
        const res = await Promise.race([promise, timeoutPromise]);
        return res;
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      const docId = sessionVal.id || user!.uid;
      const updateData: Record<string, any> = {
        status: 'Selesai',
        endTime: Date.now(),
        score,
        correctCount,
        wrongCount,
        answers: cleanAnswers,
        hiddenFromMonitor: false,
        clearedFromMonitor: false,
        examTitle: examVal.title || sessionVal.examTitle || 'Ujian',
        showScoreToStudent: examVal.showScoreToStudent === true,
      };
      if (subjectName) {
        updateData.subjectName = subjectName;
      }

      // 1. Update main session doc with setDoc merge: true (with 3-attempt strict timeout retry loop)
      let success = false;
      let attempts = 0;
      let lastErr: any = null;
      while (!success && attempts < 3) {
        try {
          attempts++;
          await withStrictTimeout(
            setDoc(doc(db, 'student_sessions', docId), updateData, { merge: true }),
            10000,
            'Timeout koneksi saat menyimpan jawaban ke server.'
          );
          success = true;
        } catch (err) {
          lastErr = err;
          console.warn(`Percobaan kirim ujian ke-${attempts} gagal, mencoba ulang...`, err);
          if (attempts < 3) {
            await new Promise(r => setTimeout(r, 1000));
          }
        }
      }

      if (!success) {
        throw lastErr || new Error('Gagal menyimpan hasil ujian ke server.');
      }

      // 2. Synchronize any matching session docs for this student and exam (single where query to avoid composite index requirement)
      if (sessionVal.studentName && sessionVal.examId) {
        try {
          const matchQ = query(
            collection(db, 'student_sessions'),
            where('examId', '==', sessionVal.examId)
          );
          const matchSnap = await getDocs(matchQ);
          for (const d of matchSnap.docs) {
            const dat = d.data();
            if (dat.studentName === sessionVal.studentName && d.id !== docId) {
              setDoc(doc(db, 'student_sessions', d.id), updateData, { merge: true }).catch(() => {});
            }
          }
        } catch (mErr) {
          console.warn("Sync matching sessions note:", mErr);
        }
      }

      // Update sessionStorage backup to Selesai
      try {
        const cached = sessionStorage.getItem('cbt_active_session_data');
        if (cached) {
          const parsed = JSON.parse(cached);
          sessionStorage.setItem('cbt_active_session_data', JSON.stringify({ ...parsed, status: 'Selesai', score, answers: cleanAnswers }));
        }
      } catch (e) {}

      // Set local session state status to Complete ONLY after saving completes/safely handled
      setSession(prev => prev ? { ...prev, status: 'Selesai', score, correctCount, wrongCount, answers: cleanAnswers } : null);
      if (sessionRef.current) {
        sessionRef.current = { ...sessionRef.current, status: 'Selesai', score, correctCount, wrongCount, answers: cleanAnswers };
      }

      // Clear local backup after successful sync
      if (examVal.id) {
        localStorage.removeItem(`cbt_answers_${docId}_${examVal.id}`);
        localStorage.removeItem(`cbt_remaining_time_${docId}_${examVal.id}`);
        if (user?.uid) {
          localStorage.removeItem(`cbt_answers_${user.uid}_${examVal.id}`);
          localStorage.removeItem(`cbt_remaining_time_${user.uid}_${examVal.id}`);
        }
      }

      // Safety: Exit fullscreen
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    } catch (e) {
      console.error("Gagal submit ujian ke server:", e);
      setIsSubmittingOrFinished(false);
      isSubmittingOrFinishedRef.current = false;
      setShowSubmitErrorModal(true);
    }
  }, [user]);

  // Real-time Clock Timer
  useEffect(() => {
    const clockTimer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);
    return () => clearInterval(clockTimer);
  }, []);

  // Listen to Settings in real-time based on session adminId
  useEffect(() => {
    if (!session?.adminId) return;
    
    const unsub = onSnapshot(doc(db, 'settings', session.adminId), (docSnap) => {
      if (docSnap.exists()) {
        setSettings(docSnap.data() as Setting);
      }
    });

    return () => unsub();
  }, [session?.adminId]);

  // Load Initial Data
  useEffect(() => {
    if (!user) return;

    // Reset all student states immediately when user changes to prevent cross-account leaks
    setSession(null);
    setExam(null);
    setQuestions([]);
    setAnswers({});
    answersRef.current = {};
    setCurrentQuestionIndex(0);
    setLoadError('');

    let isCancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryCount = 0;
    const MAX_RETRIES = 4;

    const scheduleRetryOrFail = (delayMs: number, fallbackMessage: string) => {
      if (isCancelled) return;
      if (retryCount >= MAX_RETRIES) {
        setLoadError(fallbackMessage);
        return;
      }
      retryCount++;
      retryTimer = setTimeout(() => {
        if (!isCancelled) {
          loadData();
        }
      }, delayMs);
    };

    async function loadData() {
      if (isCancelled) return;
      try {
        const targetSessionDocId = getActiveSessionDocId() || user!.uid;
        let sessData: StudentSession | null = null;
        try {
          const sessSnap = await withFirestoreTimeout(
            getDoc(doc(db, 'student_sessions', targetSessionDocId)),
            8000,
            'Timeout memuat sesi ujian.'
          );
          if (sessSnap.exists()) {
            sessData = { ...sessSnap.data(), id: sessSnap.id } as StudentSession;
          }
        } catch (sessErr) {
          console.warn("Firestore session lookup timed out or failed, checking local fallback:", sessErr);
        }

        if (!sessData) {
          // Fallback to sessionStorage session data if available
          const cachedSession = sessionStorage.getItem('cbt_active_session_data');
          if (cachedSession) {
            try {
              const parsed = JSON.parse(cachedSession);
              if (parsed && parsed.examId && parsed.studentName) {
                sessData = { ...parsed, id: parsed.id || targetSessionDocId };
                // Re-save to Firestore silently
                setDoc(doc(db, 'student_sessions', sessData.id!), parsed, { merge: true }).catch(() => {});
              }
            } catch (e) {}
          }
        }

        if (!sessData) {
          console.warn(`Session data not found (attempt ${retryCount + 1}/${MAX_RETRIES})...`);
          scheduleRetryOrFail(2000, 'Sesi ujian Anda tidak ditemukan atau telah berakhir. Silakan kembali ke halaman murid dan masukkan token ulang.');
          return;
        }
        if (isCancelled) return;

        const resolvedDocId = sessData.id || targetSessionDocId;
        sessionRef.current = { ...sessData, id: resolvedDocId };

        if (sessData.status === 'Tidak Fokus' || sessData.status === 'Melanggar') {
          sessData.status = 'Aktif';
        }
        
        // Immediately refresh lastActivity and set status to Aktif on load
        sessData.lastActivity = Date.now();
        sessData.status = 'Aktif';
        updateDoc(doc(db, 'student_sessions', resolvedDocId), {
          status: 'Aktif',
          lastActivity: Date.now()
        }).catch(() => {});
        setSession({ ...sessData, id: resolvedDocId });

        // Resolve student photo for exam page (prioritize session data, then class lookup)
        let photo = sessData.studentPhoto || undefined;
        if (!photo && sessData.className && sessData.studentName) {
          try {
            const cleanClassName = sessData.className.trim().toLowerCase();
            const cleanStudentName = sessData.studentName.trim().toLowerCase();
            const allClassesSnap = await getDocs(collection(db, 'classes'));
            const matchedClassDoc = allClassesSnap.docs.find(d => {
              const cName = (d.data().name || '').trim().toLowerCase();
              return cName === cleanClassName;
            });
            if (matchedClassDoc) {
              const students = (matchedClassDoc.data().students || []) as (string | StudentRecord)[];
              const found = students.find(s => getStudentName(s).trim().toLowerCase() === cleanStudentName);
              if (found) {
                photo = getStudentPhoto(found);
              }
            }
          } catch (e) {
            console.warn("Fallback photo lookup error:", e);
          }
        }
        if (photo) {
          setStudentPhoto(photo);
          try { sessionStorage.setItem('cbt_student_photo', photo); } catch (e) {}
        } else {
          setStudentPhoto(undefined);
        }

        // Merge with local storage backup to handle extreme connection / power failure cases
        let localBackup: Record<string, string> = {};
        try {
          const stored =
            localStorage.getItem(`cbt_answers_${resolvedDocId}_${sessData.examId}`) ||
            localStorage.getItem(`cbt_answers_${user!.uid}_${sessData.examId}`);
          if (stored) {
            localBackup = JSON.parse(stored);
          }
        } catch (e) {
          console.error("Gagal membaca backup jawaban lokal", e);
        }
        const serverAnswers = sessData.answers || {};
        const mergedAnswers = { ...localBackup, ...serverAnswers };

        setAnswers(mergedAnswers);
        answersRef.current = mergedAnswers;

        if (sessData.lastQuestionIndex !== undefined) {
          setCurrentQuestionIndex(sessData.lastQuestionIndex);
        }

        const exSnap = await withFirestoreTimeout(
          getDoc(doc(db, 'exams', sessData.examId)),
          10000,
          'Timeout memuat jadwal ujian.'
        );
        if (isCancelled) return;
        if (exSnap.exists()) {
          const exData = exSnap.data() as Exam;
          setExam(exData);

          if (exData.audioId) {
            try {
              let audioSnap = await getDoc(doc(db, 'audio_banks', exData.audioId));
              if (!audioSnap.exists()) {
                const allAudioSnap = await getDocs(collection(db, 'audio_banks'));
                const found = allAudioSnap.docs.find(d => d.id === exData.audioId || d.data().name === exData.audioId);
                if (found) {
                  audioSnap = found as any;
                }
              }
              if (audioSnap && (audioSnap as any).exists && (audioSnap as any).exists()) {
                const audioDataRaw = (audioSnap as any).data();
                if (audioDataRaw.isChunked) {
                  const chunksSnap = await getDocs(collection(db, 'audio_banks', audioSnap.id, 'chunks'));
                  const sortedChunks = chunksSnap.docs
                    .map(d => d.data() as { chunkIndex: number; data: string })
                    .sort((a, b) => a.chunkIndex - b.chunkIndex);
                  
                  const fullAudioData = sortedChunks.map(c => c.data).join('');
                  setAudioItem({
                    id: audioSnap.id,
                    ...(audioDataRaw as any),
                    audioData: fullAudioData,
                    data: fullAudioData
                  } as AudioItem);
                } else {
                  setAudioItem({
                    id: audioSnap.id,
                    ...(audioDataRaw as any),
                    audioData: audioDataRaw.audioData || audioDataRaw.driveUrl || audioDataRaw.data,
                    data: audioDataRaw.audioData || audioDataRaw.driveUrl || audioDataRaw.data
                  } as AudioItem);
                }
              }
            } catch (e) {
              console.error("Gagal load audio item with fallback", e);
            }
          }

          const targetSubId = exData.subjectId || sessData.subjectId;
          let loadedSubjectName = 'Mata Pelajaran Tidak Diketahui';
          try {
            if (targetSubId) {
              const subSnap = await getDoc(doc(db, 'subjects', targetSubId));
              if (subSnap.exists()) {
                loadedSubjectName = subSnap.data().name;
              }
            }
          } catch (e) {
            console.error("Gagal load subject name", e);
          }
          setSubjectName(loadedSubjectName);
          
          // Calculate initial time left
          const activeDuration = typeof sessData.duration === 'number' ? sessData.duration : exData.duration;
          let calculatedTimeLeft = 0;
          if (typeof sessData.remainingSeconds === 'number' && sessData.remainingSeconds > 0) {
            calculatedTimeLeft = sessData.remainingSeconds;
          } else {
            const localSaved =
              localStorage.getItem(`cbt_remaining_time_${resolvedDocId}_${exData.id}`) ||
              localStorage.getItem(`cbt_remaining_time_${user!.uid}_${exData.id}`);
            if (localSaved && !isNaN(parseInt(localSaved, 10)) && parseInt(localSaved, 10) > 0) {
              calculatedTimeLeft = parseInt(localSaved, 10);
            } else {
              const elapsed = Math.floor((Date.now() - sessData.startTime) / 1000);
              const totalSecs = Math.round(activeDuration * 60);
              calculatedTimeLeft = Math.max(0, totalSecs - elapsed);
            }
          }

          // Fetch questions with ultra-robust targeted query to save Firestore read quota
          let qs: Question[] = [];
          try {
            // First try targeted query by subjectId to avoid downloading the entire collection
            let allSnap;
            if (targetSubId) {
              allSnap = await withFirestoreTimeout(
                getDocs(query(collection(db, 'questions'), where('subjectId', '==', targetSubId))),
                12000
              );
            }
            if (!allSnap || allSnap.empty) {
              if (sessData.adminId) {
                allSnap = await withFirestoreTimeout(
                  getDocs(query(collection(db, 'questions'), where('adminId', '==', sessData.adminId))),
                  12000
                );
              } else {
                allSnap = await withFirestoreTimeout(getDocs(collection(db, 'questions')), 12000);
              }
            }
            const allQuestions = allSnap.docs.map(d => {
              const data = d.data() as any;
              let qType = data.type;
              const tCode = data.typeCode;
              if (qType === 1 || qType === '1' || tCode === 1) {
                qType = 'pilihan_ganda';
              } else if (qType === 2 || qType === '2' || tCode === 2) {
                qType = 'listening';
              } else if (qType === 3 || qType === '3' || tCode === 3) {
                qType = 'essay';
              } else if (qType === 4 || qType === '4' || tCode === 4 || qType === 5 || qType === '5' || tCode === 5) {
                qType = 'pilihan_ganda_kompleks';
              } else if (!qType) {
                qType = 'pilihan_ganda';
              }
              return {
                id: d.id,
                ...data,
                type: qType,
                typeCode: tCode || (qType === 'pilihan_ganda_kompleks' ? 4 : qType === 'listening' ? 2 : qType === 'essay' ? 3 : 1)
              } as Question;
            });

            // Filter by target subjectId or examId or loadedSubjectName
            const matchedBySubjectOrExam = allQuestions.filter(q => {
              const qAny = q as any;
              return (targetSubId && q.subjectId === targetSubId) || 
                qAny.examId === sessData.examId || 
                (loadedSubjectName && loadedSubjectName !== 'Mata Pelajaran Tidak Diketahui' && qAny.subjectName === loadedSubjectName);
            });

            let candidateQuestions = matchedBySubjectOrExam.length > 0 ? matchedBySubjectOrExam : allQuestions;

            // Apply packetName filter if specified (prioritize the student's assigned packet in multi-package exams)
            const studentPacket = (sessData.packetName && sessData.packetName.trim() !== '') 
              ? sessData.packetName 
              : exData.packetName;

            if (studentPacket && studentPacket.trim() !== '' && studentPacket !== 'Semua Paket' && studentPacket !== 'Pilih Paket') {
              const cleanExamPacket = studentPacket.trim().toLowerCase();
              const packetFiltered = candidateQuestions.filter(q => {
                if (!q.packetName) return true;
                const qPacket = q.packetName.trim().toLowerCase();
                return qPacket === 'semua paket' || qPacket === cleanExamPacket || qPacket.includes(cleanExamPacket) || cleanExamPacket.includes(qPacket);
              });

              if (packetFiltered.length > 0) {
                qs = packetFiltered;
              } else {
                qs = candidateQuestions; // fallback if packet name didn't match exactly
              }
            } else {
              qs = candidateQuestions;
            }

            // Absolute fallback: if still empty, use all questions
            if (qs.length === 0) {
              qs = allQuestions;
            }
          } catch (fetchErr) {
            console.error("Error fetching questions with ultra-robust fallback:", fetchErr);
            try {
              const allSnap = await getDocs(collection(db, 'questions'));
              qs = allSnap.docs.map(d => {
                const data = d.data() as any;
                return { id: d.id, ...data, type: data.type || 'pilihan_ganda' } as Question;
              });
            } catch (e2) {
              console.error("Ultimate fallback failed:", e2);
            }
          }
          
          const typeOrder: Record<string, number> = { 'pilihan_ganda': 1, 'listening': 2, 'essay': 3, 'pilihan_ganda_kompleks': 4, 'isian_singkat': 5 };
          
          let shouldSaveRandomization = false;
          let generatedQuestionOrder: string[] = [];
          const generatedOptionsOrder: Record<string, string[]> = {};

          if (exData.randomizeQuestions) {
            if (sessData.questionOrder && Array.isArray(sessData.questionOrder) && sessData.questionOrder.length > 0) {
              // Reorder according to the saved questionOrder in student session
              const qOrderMap = new Map<string, number>();
              sessData.questionOrder.forEach((id, idx) => qOrderMap.set(id, idx));
              
              qs.sort((a, b) => {
                const idxA = qOrderMap.has(a.id!) ? qOrderMap.get(a.id!) : 9999;
                const idxB = qOrderMap.has(b.id!) ? qOrderMap.get(b.id!) : 9999;
                return idxA - idxB;
              });
            } else {
              // Listening questions are kept in original order. Other types are shuffled.
              const listeningGroup = qs.filter(q => (q.type || 'pilihan_ganda') === 'listening');
              listeningGroup.sort((a, b) => (a.number || 0) - (b.number || 0));

              const groups: Record<number, Question[]> = { 1: [], 3: [], 4: [], 5: [] };
              qs.forEach(q => {
                const t = q.type || 'pilihan_ganda';
                if (t !== 'listening') {
                  const order = typeOrder[t] || 1;
                  if (!groups[order]) groups[order] = [];
                  groups[order].push(q);
                }
              });
              
              Object.values(groups).forEach(group => {
                group.sort(() => Math.random() - 0.5);
              });
              
              qs = [...groups[1], ...groups[3], ...listeningGroup, ...groups[4], ...groups[5]];
              generatedQuestionOrder = qs.map(q => q.id!);
              shouldSaveRandomization = true;
            }
          } else {
            // Respect the question sequence but grouped by type
            qs = qs.sort((a, b) => {
              const aType = a.type || 'pilihan_ganda';
              const bType = b.type || 'pilihan_ganda';
              if (typeOrder[aType] !== typeOrder[bType]) {
                return typeOrder[aType] - typeOrder[bType];
              }
              return (a.number || 0) - (b.number || 0);
            });
          }

           // Pre-populate shuffled options for all multiple choice questions
          qs = qs.map(q => {
            const validOptions = (['A', 'B', 'C', 'D', 'E'] as const)
              .map(opt => ({
                key: opt,
                text: q[`option${opt}` as keyof Question] as string | undefined
              }))
              .filter(item => !isOptionEmpty(item.text));

            if (exData.randomizeQuestions) {
              if (sessData.optionsOrder && sessData.optionsOrder[q.id!]) {
                const optOrder = sessData.optionsOrder[q.id!];
                const optOrderMap = new Map<string, number>();
                optOrder.forEach((key, idx) => optOrderMap.set(key, idx));
                validOptions.sort((a, b) => {
                  const idxA = optOrderMap.has(a.key) ? optOrderMap.get(a.key) : 999;
                  const idxB = optOrderMap.has(b.key) ? optOrderMap.get(b.key) : 999;
                  return idxA - idxB;
                });
              } else {
                // Shuffling choices
                validOptions.sort(() => Math.random() - 0.5);
                generatedOptionsOrder[q.id!] = validOptions.map(o => o.key);
                shouldSaveRandomization = true;
              }
            }
            
            return {
              ...q,
              shuffledOptions: validOptions
            } as any;
          });

          // If the randomization order was just generated, save it to DB immediately for session persistence
          if (shouldSaveRandomization) {
            try {
              const updatePayload: Partial<StudentSession> = {};
              if (generatedQuestionOrder.length > 0) {
                updatePayload.questionOrder = generatedQuestionOrder;
              }
              if (Object.keys(generatedOptionsOrder).length > 0) {
                updatePayload.optionsOrder = generatedOptionsOrder;
              }
              if (Object.keys(updatePayload).length > 0) {
                await updateDoc(doc(db, 'student_sessions', resolvedDocId), updatePayload);
              }
            } catch (e) {
              console.error("Gagal menyimpan metadata randomisasi ujian ke DB", e);
            }
          }

          setQuestions(qs);
          if (qs.length > 0) {
            const requestedIdx = sessData.lastQuestionIndex !== undefined ? sessData.lastQuestionIndex : 0;
            const safeIdx = Math.min(Math.max(0, requestedIdx), qs.length - 1);
            setCurrentQuestionIndex(safeIdx);
          } else {
            setCurrentQuestionIndex(0);
          }

          if (calculatedTimeLeft <= 0) {
            setTimeLeft(0);
            setTimeout(() => {
              submitExam();
            }, 500);
          } else {
            setTimeLeft(calculatedTimeLeft);
          }
        } else {
          // If exam doc not found immediately, retry up to MAX_RETRIES then show error
          scheduleRetryOrFail(2000, 'Jadwal ujian tidak ditemukan atau sudah dihapus oleh pengawas.');
          return;
        }

      } catch (err: any) {
        console.error("Gagal load data, retrying...", err);
        scheduleRetryOrFail(3000, err?.message || 'Gagal memuat data ujian dari server. Periksa koneksi internet Anda lalu coba kembali.');
      }
    }
    loadData();
    return () => {
      isCancelled = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [user]);

  const getWarningAckStorageKey = (sess: StudentSession | null | undefined, uid?: string) => {
    if (sess?.examId && sess?.studentName) {
      return `cbt_ack_warning_${sess.examId}_${sess.studentName.trim().toUpperCase()}`;
    }
    return `cbt_ack_warning_${sess?.id || uid || 'default'}`;
  };

  const readStoredAckTime = (sess: StudentSession | null | undefined, uid?: string) => {
    try {
      const key = getWarningAckStorageKey(sess, uid);
      const raw = localStorage.getItem(key) || (uid ? localStorage.getItem(`cbt_ack_warning_${uid}`) : null);
      const parsed = raw ? parseInt(raw, 10) : 0;
      return !isNaN(parsed) ? parsed : 0;
    } catch {
      return 0;
    }
  };

  // Listen to remote changes on session (for admin warnings/kicks/manual duration changes)
  const activeSessionDocId = getActiveSessionDocId();
  useEffect(() => {
    if (!user || !activeSessionDocId) return;
    const unsub = onSnapshot(doc(db, 'student_sessions', activeSessionDocId), (docSnap) => {
      if (docSnap.exists()) {
        const dat = { id: docSnap.id, ...docSnap.data() } as StudentSession;
        setSession(dat);
        if (dat.studentPhoto) {
          setStudentPhoto(dat.studentPhoto);
        }

        const storedAck = readStoredAckTime(dat, user.uid);
        const serverAck = typeof dat.acknowledgedWarningTime === 'number' ? dat.acknowledgedWarningTime : 0;
        const maxAck = Math.max(storedAck, serverAck);
        if (maxAck > 0) {
          setAcknowledgedWarningTime(prev => Math.max(prev, maxAck));
        }

        // Real-time manual duration adjustment from Admin
        if (dat.adjustedRemainingMinutes !== undefined && dat.adjustedAt !== undefined) {
          if (lastProcessedAdjustedAt.current === null || dat.adjustedAt > lastProcessedAdjustedAt.current) {
            lastProcessedAdjustedAt.current = dat.adjustedAt;
            
            // Adjust the duration based on local elapsed time to perfectly sync remaining time
            const elapsedMin = (Date.now() - dat.startTime) / 60000;
            const targetDuration = dat.adjustedRemainingMinutes + elapsedMin;
            
            // Update Firestore with the resolved duration
            updateDoc(doc(db, 'student_sessions', activeSessionDocId), {
              duration: targetDuration
            }).catch(e => console.error("Gagal update duration based on adjustment:", e));
          }
        }

        if (dat.status === 'Didiskualifikasi') {
          // Exit fullscreen immediately if disqualified
          if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
          }
        }
      }
    }, (error) => {
      console.warn("Student session snapshot warning:", error);
    });
    return () => unsub();
  }, [user, activeSessionDocId]);

  // Listen to exam duration changes
  useEffect(() => {
    if (!session?.examId) return;
    const unsub = onSnapshot(doc(db, 'exams', session.examId), (docSnap) => {
      if (docSnap.exists()) {
        const exData = docSnap.data() as Exam;
        setExam(exData);
      }
    });
    return () => unsub();
  }, [session?.examId]);

  // Recalculate time left whenever session or exam duration changes
  useEffect(() => {
    if (!session?.startTime || !exam) return;
    const activeDuration = typeof session.duration === 'number' ? session.duration : exam.duration;
    const elapsed = Math.floor((Date.now() - session.startTime) / 1000);
    const totalSecs = Math.round(activeDuration * 60);
    const calculatedTimeLeft = Math.max(0, totalSecs - elapsed);
    
    if (calculatedTimeLeft <= 0) {
      setTimeLeft(0);
      if (session.status !== 'Selesai' && session.status !== 'Didiskualifikasi' && !isSubmittingOrFinished) {
        submitExam();
      }
    } else {
      setTimeLeft(calculatedTimeLeft);
    }
  }, [session?.duration, exam?.duration, session?.startTime, exam, submitExam, isSubmittingOrFinished, session?.status]);

  // Exam Pro Plus: Listeners
  const isUnloading = useRef(false);

  useEffect(() => {
    const handleBeforeUnload = () => {
      isUnloading.current = true;
      if (user?.uid && session?.examId && timeLeftRef.current > 0) {
        try {
          localStorage.setItem(`cbt_remaining_time_${user.uid}_${session.examId}`, String(timeLeftRef.current));
        } catch (e) {}
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('unload', handleBeforeUnload); // Fallback
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('unload', handleBeforeUnload);
    };
  }, [user?.uid, session?.examId]);

  const recordViolation = async (type: string, message: string) => {
    if (isUnloading.current) return;
    if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai' || sessionRef.current?.status === 'Didiskualifikasi') return;

    // Only ignore if student has not entered fullscreen mode yet (is on start screen)
    if (!hasEnteredFullscreenOnceRef.current) {
      return;
    }

    // Ignore secondary violation triggers while the student is still away until they return to the exam page
    if (isViolationActiveRef.current) {
      return;
    }
    isViolationActiveRef.current = true;

    try {
      // Fetch latest session data directly from Firestore for accuracy and to prevent race conditions
      const activeDocId = getActiveSessionDocId();
      if (!activeDocId) return;
      const docRef = doc(db, 'student_sessions', activeDocId);
      const docSnap = await getDoc(docRef);
      if (!docSnap.exists()) return;
      
      const currentSession = docSnap.data() as StudentSession;
      if (currentSession.status === 'Selesai' || currentSession.status === 'Didiskualifikasi' || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') {
        // Exit fullscreen immediately if disqualified
        if (currentSession.status === 'Didiskualifikasi' && document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        return;
      }

      setWarningMessage(message);
      setTimeout(() => setWarningMessage(''), 5000);

      const newCount = (currentSession.violationsCount || 0) + 1;
      const max = typeof exam?.maxViolations === 'number' ? exam.maxViolations : (settings?.maxViolations !== undefined ? settings.maxViolations : 3);
      const willDisqualify = max > 0 && newCount >= max;

      await addDoc(collection(db, 'violations'), {
        sessionId: currentSession.id || user!.uid,
        studentName: currentSession.studentName || 'Siswa',
        subjectId: currentSession.subjectId || '',
        adminId: currentSession.adminId,
        type,
        status: willDisqualify ? 'Diskualifikasi otomatis' : 'Tercatat',
        timestamp: Date.now()
      });

      if (willDisqualify) {
        await updateDoc(docRef, {
          status: 'Didiskualifikasi',
          violationsCount: newCount,
          endTime: Date.now(),
          wasDisqualified: true
        });

        // Exit fullscreen immediately
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
      } else {
        const isFocusLoss = type.includes('Pindah Tab') || type.includes('Membuka aplikasi lain') || type.includes('Fokus hilang') || type.includes('Keluar Fullscreen');
        const nextStatus = isFocusLoss ? 'Tidak Fokus' : 'Melanggar';

        await updateDoc(docRef, {
          status: nextStatus,
          violationsCount: newCount,
          lastActivity: Date.now()
        });
        
        // Reset status briefly, but ONLY if they are not disqualified/done in the meantime
        // and only if it's NOT a focus-loss (so if they are still on another window, they stay 'Tidak Fokus')
        if (!isFocusLoss) {
          setTimeout(async () => {
            if (isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
            try {
              const freshSnap = await getDoc(docRef);
              if (freshSnap.exists()) {
                const freshData = freshSnap.data() as StudentSession;
                if (freshData.status === 'Melanggar' && !isSubmittingOrFinishedRef.current) {
                  await updateDoc(docRef, { status: 'Aktif' });
                }
              }
            } catch (err) {
              console.error("Gagal reset status ke Aktif", err);
            }
          }, 5000);
        }
      }
    } catch (err) {
      console.error("Gagal mencatat pelanggaran:", err);
    }
  };

  useEffect(() => {
    if (!session || session.status === 'Selesai' || session.status === 'Didiskualifikasi' || isSubmittingOrFinished || isSubmittingOrFinishedRef.current) return;

    const handleRegainFocus = async () => {
      if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
      // Reset active violation state when student returns back to the exam page
      isViolationActiveRef.current = false;
      try {
        const activeDocId = getActiveSessionDocId();
        if (!activeDocId) return;
        const docRef = doc(db, 'student_sessions', activeDocId);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const freshData = docSnap.data() as StudentSession;
          if (freshData.status === 'Selesai' || freshData.status === 'Didiskualifikasi' || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
          if (freshData.status === 'Tidak Fokus' || freshData.status === 'Melanggar') {
            await updateDoc(docRef, {
              status: 'Aktif',
              lastActivity: Date.now()
            });
            setSession(prev => prev ? { ...prev, status: 'Aktif' } : null);
          }
        }
      } catch (err) {
        console.error("Gagal memperbarui status ke Aktif saat regain focus:", err);
      }
    };

    const handleVisibilityChange = () => {
      if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
      if (!hasEnteredFullscreenOnceRef.current) {
        if (!document.hidden) handleRegainFocus();
        return;
      }

      setTimeout(() => {
        if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
        if (!document.hidden) return;
        recordViolation('Pindah Tab Browser', 'Terdeteksi pindah tab! Tindakan ini dilarang.');
      }, 500);

      if (!document.hidden) {
        handleRegainFocus();
      }
    };

    const handleBlur = () => {
      if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
      // 1. If not yet in fullscreen mode (still on initial start screen), never flag blur
      if (!isFullscreenRef.current || !hasEnteredFullscreenOnceRef.current) {
        return;
      }

      setTimeout(() => {
        if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
        if (document.hasFocus()) {
          handleRegainFocus();
          return;
        }

        // If active element is an input within our document, ignore
        if (document.activeElement && document.activeElement !== document.body) {
          return;
        }

        if (document.hidden || !document.hasFocus()) {
          recordViolation('Membuka aplikasi lain', 'Fokus hilang dari ujian! Jangan buka aplikasi lain.');
        }
      }, 500);
    };

    const handleFocus = () => {
      handleRegainFocus();
    };

    const handleFullscreenChange = () => {
      if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
      const doc = document as any;
      const fullscreenElement = doc.fullscreenElement || doc.webkitFullscreenElement;
      
      // If we are on a device that doesn't actually support true fullscreen, 
      // don't treat the absence of fullscreenElement as a violation.
      const supportsFullscreen = !!(document.documentElement.requestFullscreen || (document.documentElement as any).webkitRequestFullscreen);

      if (!fullscreenElement && supportsFullscreen) {
        setIsFullscreen(false);
        if (hasEnteredFullscreenOnceRef.current) {
          recordViolation('Keluar Fullscreen', 'Keluar dari layar penuh! Ujian harus dikerjakan secara fullscreen.');
        }
      } else if (fullscreenElement) {
        setIsFullscreen(true);
        hasEnteredFullscreenOnceRef.current = true;
        handleRegainFocus();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
      // Prevent common shortcuts and requested violations
      const key = e.key;
      const ctrl = e.ctrlKey;
      const shift = e.shiftKey;
      const meta = e.metaKey;
      const alt = e.altKey;

      if (
        key === 'Alt' ||
        key === 'Tab' ||
        key === 'Meta' ||
        key === 'Escape' ||
        key === 'F12' || 
        key === 'F5' ||
        key === 'PrintScreen' ||
        (ctrl && (key === 'r' || key === 'R' || key === 'c' || key === 'C' || key === 'v' || key === 'V' || key === 'u' || key === 'U' || key === 't' || key === 'T' || key === 'n' || key === 'N' || key === 'l' || key === 'L')) ||
        (ctrl && shift && (key === 'i' || key === 'I' || key === 'j' || key === 'J' || key === 'n' || key === 'N')) ||
        (meta && (key === 'd' || key === 'D' || key === 'e' || key === 'E' || key === 'Tab')) ||
        (alt && key === 'Tab')
      ) {
        e.preventDefault();
        let type = 'Tombol Shortcut Terlarang';
        
        if (meta && (key === 'd' || key === 'D')) type = 'Shortcut Windows + D (Desktop)';
        else if (meta && (key === 'e' || key === 'E')) type = 'Shortcut Windows + E (Explorer)';
        else if (meta && key === 'Tab') type = 'Shortcut Windows + Tab (Task View)';
        else if (alt && key === 'Tab') type = 'Shortcut Alt + Tab (Pindah Aplikasi)';
        else if (key === 'Alt') type = 'Menekan Tombol Alt';
        else if (key === 'Tab') type = 'Menekan Tombol Tab';
        else if (key === 'Meta') type = 'Membuka Start Menu / Windows';
        else if (key === 'Escape') type = 'Keluar dari Layar Penuh';
        else if (key === 'PrintScreen') type = 'Screenshot Layar';
        else if (key === 'F12' || (ctrl && shift && (key === 'i' || key === 'I'))) type = 'Membuka Developer Tools';
        else if (key === 'F5' || (ctrl && (key === 'r' || key === 'R'))) type = 'Menyegarkan Halaman (Reload)';
        else if (ctrl && (key === 'c' || key === 'C')) type = 'Shortcut Ctrl + C (Copy)';
        else if (ctrl && (key === 'v' || key === 'V')) type = 'Shortcut Ctrl + V (Paste)';
        else if (ctrl && (key === 't' || key === 'T')) type = 'Shortcut Ctrl + T (New Tab)';
        else if (ctrl && (key === 'n' || key === 'N') && !shift) type = 'Shortcut Ctrl + N (New Window)';
        else if (ctrl && shift && (key === 'n' || key === 'N')) type = 'Shortcut Ctrl + Shift + N (Incognito)';
        else if (ctrl && (key === 'l' || key === 'L')) type = 'Shortcut Ctrl + L (Address Bar)';
        else if (ctrl && (key === 'u' || key === 'U')) type = 'Shortcut Ctrl + U (View Source)';

        recordViolation(type, `Aksi terlarang terdeteksi: ${type}`);
      }
    };

    const handleCopyPaste = (e: Event) => {
      if (isSubmittingOrFinished || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
      e.preventDefault();
      recordViolation('Menyalin / Menempel', 'Menyalin atau menempel teks sangat dilarang.');
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('copy', handleCopyPaste);
    document.addEventListener('paste', handleCopyPaste);
    document.addEventListener('contextmenu', (e) => e.preventDefault()); // no right click

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('copy', handleCopyPaste);
      document.removeEventListener('paste', handleCopyPaste);
      document.removeEventListener('contextmenu', (e) => e.preventDefault());
    };
  }, [session, settings, isSubmittingOrFinished, user]);

  // Request Fullscreen
  const requestFullscreen = () => {
    isViolationActiveRef.current = false;
    hasEnteredFullscreenOnceRef.current = true;
    setIsFullscreen(true);
    const activeDocId = getActiveSessionDocId();
    if (activeDocId && sessionRef.current?.status !== 'Selesai' && !isSubmittingOrFinishedRef.current) {
      updateDoc(doc(db, 'student_sessions', activeDocId), {
        status: 'Aktif',
        lastActivity: Date.now()
      }).catch(() => {});
      setSession(prev => prev ? { ...prev, status: 'Aktif' } : null);
    }
    const docEl = document.documentElement as any;
    if (docEl.requestFullscreen) {
      docEl.requestFullscreen().catch((err: any) => {
        console.error(`Error attempting to enable fullscreen: ${err.message}`);
        // If it fails, proceed anyway for user experience
        setIsFullscreen(true);
      });
    } else if (docEl.webkitRequestFullscreen) {
      docEl.webkitRequestFullscreen();
      setIsFullscreen(true);
    } else {
      // No fullscreen API support, proceed anyway
      setIsFullscreen(true);
    }
  };

  // Keep timeLeftRef in sync with state
  const timeLeftRef = useRef<number>(timeLeft);
  useEffect(() => {
    timeLeftRef.current = timeLeft;
  }, [timeLeft]);

  // Timer & Heartbeat
  useEffect(() => {
    if (!session || session.status === 'Selesai' || session.status === 'Didiskualifikasi' || isSubmittingOrFinished || isSubmittingOrFinishedRef.current) return;

    const timer = setInterval(() => {
      setTimeLeft(prev => {
        const next = prev - 1;
        timeLeftRef.current = Math.max(0, next);
        if (next <= 0) {
          clearInterval(timer);
          if (!isSubmittingOrFinishedRef.current && sessionRef.current?.status !== 'Selesai') {
            submitExam();
          }
          return 0;
        }
        return next;
      });
    }, 1000);

    const heartbeat = setInterval(() => {
      if (isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
      const curSecs = timeLeftRef.current;
      const activeDocId = getActiveSessionDocId();
      if (activeDocId) {
        updateDoc(doc(db, 'student_sessions', activeDocId), {
          lastActivity: Date.now(),
          remainingSeconds: curSecs
        }).catch(()=>{});
        if (session.examId) {
          try {
            localStorage.setItem(`cbt_remaining_time_${activeDocId}_${session.examId}`, String(curSecs));
          } catch (e) {}
        }
      }
    }, 30000); // every 30s to preserve Firestore write quota while staying well under 180s offline threshold

    return () => { clearInterval(timer); clearInterval(heartbeat); };
  }, [session?.status, session?.examId, user?.uid, isFullscreen, isSubmittingOrFinished, submitExam, getActiveSessionDocId]);

  // Throttled interaction heartbeat to update lastActivity in Firestore on mobile user interaction
  const lastActivityUpdateRef = useRef<number>(0);
  useEffect(() => {
    if (!user || !session || session.status === 'Selesai' || session.status === 'Didiskualifikasi' || isSubmittingOrFinished) return;

    const handleUserInteraction = () => {
      const now = Date.now();
      const activeDocId = getActiveSessionDocId();
      // Update at most once every 30 seconds on touch/scroll to keep online status fresh without wasting quota
      if (activeDocId && now - lastActivityUpdateRef.current > 30000) {
        lastActivityUpdateRef.current = now;
        updateDoc(doc(db, 'student_sessions', activeDocId), {
          lastActivity: now,
          remainingSeconds: timeLeftRef.current
        }).catch(() => {});
      }
    };

    const events = ['pointerdown', 'touchstart', 'scroll', 'click', 'keydown'];
    events.forEach(evt => window.addEventListener(evt, handleUserInteraction, { passive: true }));

    return () => {
      events.forEach(evt => window.removeEventListener(evt, handleUserInteraction));
    };
  }, [user, session?.status, isSubmittingOrFinished]);

  const scrollToTop = useCallback(() => {
    if (mainContentRef.current) {
      mainContentRef.current.scrollTop = 0;
    }
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    requestAnimationFrame(() => {
      if (mainContentRef.current) {
        mainContentRef.current.scrollTop = 0;
      }
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    });
  }, []);

  // Reset main content scroll position to top whenever question index changes
  useEffect(() => {
    scrollToTop();
  }, [currentQuestionIndex, scrollToTop]);

  // Handle question change and persistence
  const changeQuestion = async (newIndex: number) => {
    setCurrentQuestionIndex(newIndex);
    scrollToTop();

    // Flush any pending text answer debounce immediately on question change
    if (answerDebounceTimerRef.current) {
      clearTimeout(answerDebounceTimerRef.current);
      answerDebounceTimerRef.current = null;
    }

    const activeDocId = getActiveSessionDocId();
    if (activeDocId) {
      try {
        await updateDoc(doc(db, 'student_sessions', activeDocId), {
          lastQuestionIndex: newIndex,
          lastActivity: Date.now(),
          remainingSeconds: timeLeftRef.current,
          answers: answersRef.current
        });
      } catch (e) {
        console.warn("Gagal simpan progress soal ke server", e);
      }
    }
  };

  const handleAnswer = (qId: string, ans: string, isText = false) => {
    const newAnswers = { ...answersRef.current, [qId]: ans };
    setAnswers(newAnswers);
    answersRef.current = newAnswers;

    const activeDocId = getActiveSessionDocId();
    // Backup answers locally in case of electricity / connection loss
    if (session?.examId && activeDocId) {
      try {
        localStorage.setItem(`cbt_answers_${activeDocId}_${session.examId}`, JSON.stringify(newAnswers));
        localStorage.setItem(`cbt_remaining_time_${activeDocId}_${session.examId}`, String(timeLeftRef.current));
      } catch (e) {}
    }

    const saveToServer = async () => {
      const docId = getActiveSessionDocId();
      if (!docId || isSubmittingOrFinishedRef.current || sessionRef.current?.status === 'Selesai') return;
      try {
        await updateDoc(doc(db, 'student_sessions', docId), {
          answers: answersRef.current,
          remainingSeconds: timeLeftRef.current,
          lastActivity: Date.now()
        });
      } catch(e) { 
        console.warn("Gagal simpan jawaban sementara ke server, tersimpan lokal."); 
      }
    };

    if (isText) {
      // Debounce text inputs (essay & isian singkat) by 1200ms to eliminate write-throttling & queue contention
      if (answerDebounceTimerRef.current) {
        clearTimeout(answerDebounceTimerRef.current);
      }
      answerDebounceTimerRef.current = setTimeout(saveToServer, 1200);
    } else {
      // Immediate save for single-click choices
      if (answerDebounceTimerRef.current) {
        clearTimeout(answerDebounceTimerRef.current);
        answerDebounceTimerRef.current = null;
      }
      saveToServer();
    }
  };

  const formatTime = (secs: number) => {
    const cleanSecs = Math.max(0, Math.floor(secs));
    const h = Math.floor(cleanSecs / 3600);
    const m = Math.floor((cleanSecs % 3600) / 60);
    const s = cleanSecs % 60;
    if (h > 0) return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const currentQ = questions[currentQuestionIndex];

  useEffect(() => {
    // Run comprehensive math rendering on current question and options
    const render = () => {
      renderMathInContainers('.ql-editor');
    };

    render();
    const frameId = requestAnimationFrame(render);
    const timerId = setTimeout(render, 50);

    return () => {
      cancelAnimationFrame(frameId);
      clearTimeout(timerId);
    };
  }, [currentQuestionIndex, questions, currentQ]);

  if (loadError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center border">
          <div className="w-20 h-20 mx-auto rounded-full bg-red-100 text-red-600 flex items-center justify-center mb-6">
            <ShieldAlert className="w-10 h-10" />
          </div>
          <h2 className="text-xl font-bold text-slate-800 mb-2">Akses Ditolak</h2>
          <p className="text-slate-500 mb-6 text-sm">{loadError}</p>
          <button
            onClick={async () => {
              sessionStorage.removeItem('cbt_active_session_id');
              sessionStorage.removeItem('cbt_active_session_data');
              if (studentProfile) {
                navigate('/student');
              } else {
                await logout();
                navigate('/');
              }
            }}
            className="bg-slate-900 hover:bg-slate-800 text-white px-6 py-2 rounded-lg font-medium transition-colors w-full cursor-pointer"
          >
            {studentProfile ? 'Kembali ke Halaman Murid' : 'Kembali ke Beranda'}
          </button>
        </div>
      </div>
    );
  }

  if (!session || !exam) {
    return <div className="min-h-screen flex items-center justify-center bg-slate-900"><Loader2 className="w-8 h-8 text-white animate-spin" /></div>;
  }

  if (session.status === 'Selesai' || session.status === 'Didiskualifikasi') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center border top-4">
          <div className={`w-20 h-20 mx-auto rounded-full flex items-center justify-center mb-6 ${session.status === 'Didiskualifikasi' ? 'bg-red-100 text-red-600' : 'bg-green-100 text-green-600'}`}>
            {session.status === 'Didiskualifikasi' ? <ShieldAlert className="w-10 h-10" /> : <Save className="w-10 h-10" />}
          </div>
          <h2 className="text-2xl font-bold text-slate-800 mb-2">
            {session.status === 'Didiskualifikasi' ? 'Diskualifikasi Peserta' : 'Ujian Selesai'}
          </h2>
          <p className="text-slate-500 mb-6 font-medium leading-relaxed">
            {session.status === 'Didiskualifikasi' 
              ? 'Sesi ujian Anda telah dihentikan oleh pengawas karena terdeteksi adanya pelanggaran tata tertib ujian.' 
              : 'Terima kasih, pengerjaan ujian Anda telah selesai dan seluruh jawaban Anda telah berhasil disimpan secara aman di server.'}
          </p>

          {session.status === 'Selesai' && exam.showScoreToStudent && (
            <div className="mb-6 bg-slate-50 rounded-xl p-5 border border-slate-200/60 text-center animate-in zoom-in-95 duration-300">
              <div className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest mb-1.5 font-sans">
                Skor Akhir Anda
              </div>
              <div className="text-5xl font-black text-blue-600 font-mono tracking-tight">
                {session.score !== undefined ? (typeof session.score === 'number' ? session.score.toFixed(1) : parseFloat(session.score).toFixed(1)) : '0.0'}
              </div>
              <div className="flex items-center justify-center gap-5 mt-4 pt-4 border-t border-slate-200 text-xs font-bold text-slate-600">
                <div className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shadow-sm shadow-emerald-200"></span>
                  <span>Benar: {session.correctCount ?? 0}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shadow-sm shadow-amber-200"></span>
                  <span>Salah: {session.wrongCount ?? 0}</span>
                </div>
              </div>
            </div>
          )}
          <button
            onClick={async () => {
              sessionStorage.removeItem('cbt_active_session_id');
              sessionStorage.removeItem('cbt_active_session_data');
              if (studentProfile) {
                navigate('/student/nilai');
              } else {
                await logout();
                navigate('/');
              }
            }}
            className="bg-blue-600 hover:bg-blue-700 text-white px-6 py-2 rounded-lg font-medium transition-colors w-full cursor-pointer"
          >
            {studentProfile ? 'Kembali ke Halaman Murid' : 'Kembali ke Beranda'}
          </button>
        </div>
      </div>
    );
  }

  const effectiveAckWarningTime = Math.max(
    acknowledgedWarningTime,
    session.acknowledgedWarningTime || 0,
    readStoredAckTime(session, user?.uid)
  );

  const adminWarningModal = session && session.adminWarningTime && session.adminWarningTime > effectiveAckWarningTime ? (
    <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
      <div className="bg-white rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.3)] max-w-md w-full border border-red-100 p-6 flex flex-col items-center text-center animate-in scale-in duration-200">
        <div className="w-16 h-16 rounded-full bg-red-100 text-red-600 flex items-center justify-center mb-4 shadow-sm animate-bounce">
          <ShieldAlert className="w-8 h-8" />
        </div>
        <h3 className="text-lg font-extrabold text-red-600 uppercase tracking-widest mb-1 font-sans">
          Teguran Kedisiplinan
        </h3>
        <p className="text-[10px] text-slate-400 uppercase tracking-wider font-bold mb-4">
          Pesan Dari Pengawas Ujian
        </p>
        <div className="w-full bg-red-50/50 rounded-xl p-4 border border-red-100/50 mb-6 text-left">
          <p className="text-xs text-red-700 leading-relaxed font-semibold">
            {session.adminWarningMessage || "Mohon penuhi instruksi keselamatan ujian agar pengerjaan tetap aman!"}
          </p>
        </div>
        <button 
          onClick={() => {
            const ackTime = session.adminWarningTime!;
            setAcknowledgedWarningTime(ackTime);
            try {
              const key = getWarningAckStorageKey(session, user?.uid);
              localStorage.setItem(key, String(ackTime));
              if (user?.uid) {
                localStorage.setItem(`cbt_ack_warning_${user.uid}`, String(ackTime));
              }
            } catch {}
            const targetDocId = session.id || user?.uid;
            if (targetDocId) {
              updateDoc(doc(db, 'student_sessions', targetDocId), {
                acknowledgedWarningTime: ackTime
              }).catch(() => {});
            }
          }}
          className="w-full py-3 bg-red-600 hover:bg-red-700 active:bg-red-800 text-white font-bold text-sm tracking-wider uppercase rounded-xl transition-all shadow-md active:scale-95 cursor-pointer font-sans"
        >
          Oke, Saya Mengerti
        </button>
      </div>
    </div>
  ) : null;

  if (!isFullscreen && session.status !== 'Selesai' && session.status !== 'Didiskualifikasi') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-900 text-white p-6 text-center">
        {adminWarningModal}
        <Maximize className="w-16 h-16 text-blue-400 mb-6" />
        <h1 className="text-3xl font-bold mb-4">Mulai Ujian</h1>
        <p className="max-w-md text-slate-300 mb-8 leading-relaxed">
          Ujian ini menggunakan sistem keamanan Exam Pro Plus. Layar akan diubah menjadi fullscreen. 
          Anda dilarang berpindah tab, membuka aplikasi lain, keluar layar penuh, atau melakukan kombinasi tombol terlarang.
        </p>
        <button 
          onClick={requestFullscreen}
          className="bg-blue-600 hover:bg-blue-500 text-white px-8 py-3 rounded-lg font-medium text-lg shadow-lg hover:shadow-xl transition-all"
        >
          Masuk ke Mode Layar Penuh
        </button>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="h-[100dvh] overflow-hidden bg-slate-50 flex flex-col select-none">

      {/* Admin Warning Modal Overlay */}
      {adminWarningModal}
      
      {/* Alert Overlay */}
      <AnimatePresence>
        {warningMessage && (
          <motion.div 
            initial={{ opacity: 0, y: -50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -50 }}
            className="fixed top-4 left-1/2 -translate-x-1/2 z-50 bg-red-600 text-white px-6 py-3 rounded-xl shadow-2xl flex items-center space-x-3 w-max max-w-[90vw]"
          >
            <AlertTriangle className="w-6 h-6 animate-pulse" />
            <span className="font-bold">{warningMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Custom Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-[0_25px_60px_rgba(0,0,0,0.4)] max-w-md w-full border border-slate-100 p-6 flex flex-col items-center animate-in scale-in duration-200">
            <div className="w-16 h-16 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center mb-4 shadow-sm">
              <Save className="w-8 h-8 animate-pulse" />
            </div>
            
            <h3 className="text-lg font-extrabold text-slate-800 uppercase tracking-wider mb-2 font-sans">
              {Object.keys(answers).length < questions.length ? 'Peringatan: Soal Belum Selesai' : 'Selesaikan Ujian?'}
            </h3>
            
            <p className="text-xs text-slate-500 mb-6 text-center leading-relaxed font-medium">
              {Object.keys(answers).length < questions.length 
                ? `Terdapat ${questions.length - Object.keys(answers).length} soal yang belum Anda jawab. Apakah Anda yakin ingin mengakhiri sesi ujian ini sekarang?`
                : 'Apakah Anda yakin ingin mengakhiri sesi ujian ini? Semua jawaban Anda telah tersimpan secara otomatis di server sistem.'}
              {" "}Anda tidak dapat mengubah jawaban setelah menyelesaikan ujian.
            </p>

            {/* Stats Summary */}
            <div className="w-full bg-slate-50 rounded-xl p-4 border border-slate-200/60 mb-6 font-sans">
              <div className="grid grid-cols-2 gap-4 text-center">
                <div>
                  <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-1">Total Soal</p>
                  <p className="text-lg font-black text-slate-700">{questions.length}</p>
                </div>
                <div>
                  <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-1">Sudah Dijawab</p>
                  <p className="text-lg font-black text-green-600">{Object.keys(answers).length}</p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 w-full">
              <button 
                disabled={isSavingSubmission}
                onClick={() => setShowConfirmModal(false)}
                className="w-full py-3 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer font-sans disabled:opacity-50"
              >
                Kembali
              </button>
              <button 
                disabled={isSavingSubmission}
                onClick={async () => {
                  setIsSavingSubmission(true);
                  try {
                    await submitExam(true);
                  } finally {
                    setIsSavingSubmission(false);
                    setShowConfirmModal(false);
                  }
                }}
                className="w-full py-3 bg-green-600 hover:bg-green-700 text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all shadow-md active:scale-95 cursor-pointer font-sans disabled:opacity-50 flex items-center justify-center"
              >
                {isSavingSubmission ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin mr-2" />
                    Menyimpan...
                  </>
                ) : (
                  'Selesai & Kirim'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Network Connectivity Error Modal */}
      {showSubmitErrorModal && (
        <div className="fixed inset-0 z-[100000] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-[0_25px_60px_rgba(0,0,0,0.5)] max-w-sm w-full border border-slate-100 p-6 flex flex-col items-center text-center animate-in scale-in duration-200">
            <div className="w-16 h-16 rounded-full bg-red-50 text-red-600 flex items-center justify-center mb-4 border border-red-100">
              <AlertTriangle className="w-8 h-8 animate-bounce" />
            </div>
            
            <h3 className="text-base font-extrabold text-red-600 uppercase tracking-wider mb-2 font-sans">
              Koneksi Terganggu / Hilang
            </h3>
            
            <p className="text-xs text-slate-500 mb-6 leading-relaxed font-sans font-medium">
              Sinyal atau koneksi internet pada perangkat Anda sedang terganggu. 
              <br className="mb-2"/>
              <strong>Tenang, seluruh jawaban Anda aman dan tidak hilang.</strong> 
              <br className="mb-2"/>
              Silakan periksa koneksi Wi-Fi/data seluler Anda, lalu tekan tombol <strong>Coba Lagi</strong> untuk mengirim ulang hasil ujian Anda.
            </p>

            <div className="flex gap-3 w-full">
              <button 
                onClick={() => setShowSubmitErrorModal(false)}
                className="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer font-sans"
              >
                Tutup
              </button>
              <button 
                onClick={async () => {
                  setShowSubmitErrorModal(false);
                  await submitExam(true);
                }}
                className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all shadow-md active:scale-95 cursor-pointer font-sans"
              >
                Coba Lagi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="bg-white border-b border-slate-200 px-2 sm:px-4 py-1.5 sm:py-2 shrink-0 flex items-center justify-between sticky top-0 z-40 gap-2">
        <div className="flex items-center min-w-0 flex-1 gap-2 sm:gap-2.5">
          <StudentCardPhoto
            photo={studentPhoto || session.studentPhoto}
            studentName={session.studentName}
            className="w-8 h-11 sm:w-10 sm:h-14 rounded-md border border-slate-300 shadow-3xs shrink-0 object-cover"
            showPlaceholderLabel={false}
          />
          <div className="flex items-center flex-wrap gap-1.5 sm:gap-2 min-w-0">
            <h1 className="font-bold text-slate-800 text-xs sm:text-sm leading-tight truncate max-w-[150px] sm:max-w-xs md:max-w-md">{exam.title}</h1>
            <div className="flex items-center bg-blue-600 text-white px-2 sm:px-2.5 py-0.5 rounded text-[10px] sm:text-xs font-bold uppercase tracking-wider shadow-3xs truncate max-w-[110px] sm:max-w-none">
              {session.studentName}
            </div>
            <div className="flex items-center bg-slate-800 text-white px-2 sm:px-2.5 py-0.5 rounded text-[10px] sm:text-xs font-bold uppercase tracking-wider shadow-3xs">
              {session.className}
            </div>
            <span className="text-[10px] text-slate-500 font-bold uppercase tracking-tight hidden sm:inline">
              {subjectName}
            </span>
            {isOnline ? (
              <div className="flex items-center bg-emerald-500 text-white px-1.5 sm:px-2 py-0.5 rounded text-[8px] sm:text-[9px] font-extrabold uppercase tracking-widest leading-none shadow-3xs transition-all duration-300">
                <span className="w-1.5 h-1.5 bg-white rounded-full mr-1 animate-pulse"></span>
                <Wifi className="w-2.5 h-2.5 sm:w-3 sm:h-3 mr-1" />
                <span>ONLINE</span>
              </div>
            ) : (
              <div className="flex items-center bg-rose-500 text-white px-1.5 sm:px-2 py-0.5 rounded text-[8px] sm:text-[9px] font-extrabold uppercase tracking-widest leading-none shadow-3xs animate-bounce border border-rose-600">
                <span className="w-1.5 h-1.5 bg-white rounded-full mr-1 animate-ping"></span>
                <WifiOff className="w-2.5 h-2.5 sm:w-3 sm:h-3 mr-1" />
                <span>OFFLINE</span>
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center space-x-1.5 sm:space-x-3 text-slate-700 shrink-0">
          <div className="flex items-center text-red-600 font-bold bg-red-50 px-1.5 sm:px-2 py-0.5 rounded text-[9px] sm:text-[10px] uppercase tracking-wider border border-red-100">
            <ShieldAlert className="w-3 h-3 sm:w-3.5 sm:h-3.5 mr-1" />
            <span className="hidden sm:inline">Pelanggaran: </span>
            <span>{session.violationsCount}</span>
          </div>
          <div className={`flex items-center px-2 sm:px-3 py-0.5 sm:py-1 rounded border ${timeLeft < 300 ? 'bg-red-50 border-red-200 text-red-700 animate-pulse' : 'bg-blue-50 border-blue-200 text-blue-700'}`}>
            <Clock className="w-3.5 h-3.5 mr-1 sm:mr-1.5" />
            <span className="font-mono stroke-2 font-bold text-xs sm:text-sm tracking-widest">{formatTime(timeLeft)}</span>
          </div>
          <button
            onClick={() => setShowConfirmModal(true)}
            className="flex items-center bg-green-600 hover:bg-green-700 active:bg-green-800 text-white font-bold text-[10px] sm:text-xs uppercase tracking-wider rounded-lg px-2 sm:px-3 py-1 sm:py-1.5 shadow-sm transition-all duration-150 cursor-pointer"
            title="Kumpulkan ujian sekarang"
          >
            <Save className="w-3.5 h-3.5 mr-1 sm:mr-1.5 hidden sm:inline" />
            <span>Kumpulkan</span>
          </button>
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 flex overflow-hidden">
        {/* Main Content */}
        <div ref={mainContentRef} className="flex-1 overflow-y-auto p-2 sm:p-4 md:p-6 bg-slate-50">
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 w-full max-w-4xl mx-auto p-3 sm:p-5 md:p-6 flex flex-col h-auto md:min-h-full">
            {currentQ ? (
               <div className="flex-1 flex flex-col">
                  <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
                     <span className="bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-bold px-2 py-0.5 rounded uppercase tracking-wider">Soal No. {currentQuestionIndex + 1}</span>
                     <span className="text-slate-400 text-[10px] font-bold uppercase">Bobot: {currentQ.weight}</span>
                  </div>
                  
                                     {currentQ.type === 'listening' && (
                     <div className="mb-6 space-y-3">
                       {/* 1. Global Listening Audio from Manajemen Audio (Audio Bank) */}
                       {audioItem && (
                         <div className="bg-blue-50/80 border border-blue-200 rounded-xl p-4 flex flex-col gap-3 shadow-xs">
                           <div className="flex items-center justify-between">
                             <div className="flex items-center space-x-2">
                               <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center font-bold text-sm">
                                 🎧
                               </div>
                               <div>
                                 <h4 className="text-xs font-bold text-blue-900 uppercase tracking-wide">Audio Listening: {audioItem.name}</h4>
                                 <p className="text-[10px] text-blue-600 font-medium">
                                   {audioItem.allowRepeat === 'Ya' ? 'Pengulangan Diizinkan (Bisa diputar kembali)' : 'Sekali Putar (Audio hanya dapat diputar sekali)'}
                                 </p>
                               </div>
                             </div>
                           </div>
                           <div>
                             <CustomAudioPlayer 
                               audioItem={audioItem} 
                               hasPlayedAudio={hasPlayedAudio} 
                               setHasPlayedAudio={setHasPlayedAudio} 
                             />
                           </div>
                         </div>
                       )}

                       {/* 2. Specific Audio for this Question from Edit Soal (Google Drive / Direct URL) */}
                       {currentQ.audioUrl && (
                         <div className="bg-sky-50/90 border border-sky-200 rounded-xl p-4 flex flex-col gap-3 shadow-xs">
                           <div className="flex items-center justify-between">
                             <div className="flex items-center space-x-2">
                               <div className="w-8 h-8 rounded-lg bg-sky-600 text-white flex items-center justify-center font-bold text-sm">
                                 🔊
                               </div>
                               <div>
                                 <h4 className="text-xs font-bold text-sky-900 uppercase tracking-wide">Audio Soal No. {currentQuestionIndex + 1}</h4>
                                 <p className="text-[10px] text-sky-600 font-medium">
                                   Audio khusus untuk pertanyaan ini
                                 </p>
                               </div>
                             </div>
                           </div>
                           <div>
                             <CustomAudioPlayer 
                               audioItem={{
                                 name: `Audio Soal No. ${currentQuestionIndex + 1}`,
                                 fileName: 'soal_audio',
                                 audioData: currentQ.audioUrl,
                                 driveUrl: currentQ.audioUrl,
                                 duration: 0,
                                 allowRepeat: 'Ya',
                                 createdAt: Date.now()
                               }} 
                               hasPlayedAudio={false} 
                               setHasPlayedAudio={() => {}} 
                             />
                           </div>
                         </div>
                       )}
                     </div>
                   )}
                   
                   <div dir="auto" className="prose max-w-none text-slate-800 text-sm font-medium mb-6 leading-relaxed ql-editor px-0 py-0" dangerouslySetInnerHTML={{ __html: formatHTML(currentQ.question) }} />

                  {currentQ.type === 'essay' ? (
                     <div className="mt-4 flex flex-col flex-1">
                       <div className="flex items-center justify-between mb-2">
                         <label className="text-xs font-bold text-slate-500 uppercase flex items-center">
                           <span className="w-1.5 h-1.5 bg-purple-500 rounded-full mr-1.5 animate-pulse"></span>
                           Jawaban Essay Anda:
                         </label>
                         <span className="text-[10px] bg-purple-50 text-purple-700 border border-purple-100 rounded px-1.5 py-0.5 font-bold uppercase">
                           Sistem Essay
                         </span>
                       </div>
                       <textarea
                         rows={8}
                         value={answers[currentQ.id!] || ''}
                        onChange={(e) => handleAnswer(currentQ.id!, e.target.value, true)}
                         placeholder="Ketikkan jawaban lengkap Anda secara detail di sini..."
                         className="w-full p-4 text-sm bg-white border border-slate-200 rounded-xl outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 resize-y font-medium text-slate-800 leading-relaxed shadow-xs transition-all animate-in fade-in"
                       />
                       <p className="text-[10px] text-slate-400 mt-1.5 italic font-medium">Jawaban Anda disimpan secara otomatis saat Anda mengetik atau berpindah soal.</p>
                     </div>
                  ) : currentQ.type === 'isian_singkat' ? (
                     <div className="mt-4 flex flex-col flex-1">
                       <div className="flex items-center justify-between mb-2">
                         <label className="text-xs font-bold text-slate-500 uppercase flex items-center">
                           <span className="w-1.5 h-1.5 bg-amber-550 rounded-full mr-1.5 animate-pulse animate-duration-1000"></span>
                           Jawaban Singkat Anda:
                         </label>
                         <span className="text-[10px] bg-amber-50 text-amber-700 border border-amber-250 rounded px-1.5 py-0.5 font-bold uppercase">
                           Isian Singkat
                         </span>
                       </div>
                       <input
                         type="text"
                         value={answers[currentQ.id!] || ''}
                        onChange={(e) => handleAnswer(currentQ.id!, e.target.value, true)}
                         placeholder="Ketikkan jawaban singkat Anda di sini..."
                         className="w-full p-4 text-sm bg-white border border-slate-200 rounded-xl outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 font-bold text-slate-800 shadow-xs transition-all animate-in fade-in"
                       />
                       <p className="text-[10px] text-slate-400 mt-1.5 italic font-medium">Jawaban Anda disimpan secara otomatis saat Anda mengetik atau berpindah soal.</p>
                     </div>
                  ) : currentQ.type === 'pilihan_ganda_kompleks' ? (
                     <div className="space-y-2 mt-auto">
                       <div className="flex items-center justify-between mb-3">
                          <label className="text-xs font-bold text-slate-500 uppercase flex items-center">
                             <span className="w-1.5 h-1.5 bg-teal-500 rounded-full mr-1.5 animate-pulse"></span>
                             Pilih Jawaban Anda (Bisa Lebih Dari 1):
                          </label>
                          <span className="text-[10px] font-bold uppercase border rounded px-1.5 py-0.5 bg-teal-50 text-teal-700 border-teal-100">
                             PG Kompleks
                          </span>
                       </div>
                       {((currentQ as any).shuffledOptions || []).map((optItem: any, idx: number) => {
                         const displayLabel = ['A', 'B', 'C', 'D', 'E'][idx];
                         const selectedKeys = (answers[currentQ.id!] || '').split(',').map(s => s.trim()).filter(Boolean);
                         const isSelected = selectedKeys.includes(optItem.key);
                         
                         return (
                           <label 
                             key={optItem.key}
                             className={`flex items-start p-3 rounded-lg border cursor-pointer transition-all ${isSelected ? 'border-teal-500 bg-teal-50 shadow-sm' : 'border-slate-200 bg-white hover:border-teal-300 hover:bg-slate-50'}`}
                           >
                             <input 
                               type="checkbox" 
                               className="sr-only" 
                               checked={isSelected}
                               onChange={() => {
                                 const currentVal = answers[currentQ.id!] || '';
                                 const currentKeys = currentVal.split(',').map(s => s.trim()).filter(Boolean);
                                 let nextKeys: string[];
                                 if (currentKeys.includes(optItem.key)) {
                                   nextKeys = currentKeys.filter(k => k !== optItem.key);
                                 } else {
                                   nextKeys = [...currentKeys, optItem.key].sort();
                                 }
                                 handleAnswer(currentQ.id!, nextKeys.join(','));
                               }}
                             />
                             <span className={`shrink-0 w-6 h-6 rounded border flex items-center justify-center font-bold text-[11px] mr-3 ${isSelected ? 'border-teal-600 bg-teal-600 text-white' : 'border-slate-300 text-slate-500'}`}>
                               {displayLabel}
                             </span>
                             <div dir="auto" className="flex-1 text-sm text-slate-700 ql-editor p-0 [&_p]:m-0 [&_p]:p-0 leading-6" dangerouslySetInnerHTML={{ __html: formatHTML(optItem.text) }} />
                           </label>
                         );
                       })}
                     </div>
                  ) : (
                    <div className="space-y-2 mt-auto">
                      <div className="flex items-center justify-between mb-3">
                         <label className="text-xs font-bold text-slate-500 uppercase flex items-center">
                            <span className="w-1.5 h-1.5 bg-blue-500 rounded-full mr-1.5 animate-pulse"></span>
                            Pilih Jawaban Anda:
                         </label>
                         <span className="text-[10px] font-bold uppercase border rounded px-1.5 py-0.5 bg-blue-50 text-blue-700 border-blue-100">
                            {currentQ.type === 'listening' ? 'Listening' : 'Pilihan Ganda'}
                         </span>
                      </div>
                      {((currentQ as any).shuffledOptions || []).map((optItem: any, idx: number) => {
                        const displayLabel = ['A', 'B', 'C', 'D', 'E'][idx];
                        const isSelected = answers[currentQ.id!] === optItem.key;
                        
                        return (
                          <label 
                            key={optItem.key}
                            className={`flex items-start p-3 rounded-lg border cursor-pointer transition-all ${isSelected ? 'border-blue-500 bg-blue-50 shadow-sm' : 'border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50'}`}
                          >
                            <input 
                              type="radio" 
                              className="sr-only" 
                              checked={isSelected}
                              onChange={() => handleAnswer(currentQ.id!, optItem.key)}
                            />
                            <span className={`shrink-0 w-6 h-6 rounded-full border flex items-center justify-center font-bold text-[11px] mr-3 ${isSelected ? 'border-blue-500 bg-blue-600 text-white' : 'border-slate-300 text-slate-500'}`}>
                              {displayLabel}
                            </span>
                            <div dir="auto" className="flex-1 text-sm text-slate-700 ql-editor p-0 [&_p]:m-0 [&_p]:p-0 leading-6" dangerouslySetInnerHTML={{ __html: formatHTML(optItem.text) }} />
                          </label>
                        );
                      })}
                    </div>
                  )}
               </div>
            ) : (
               <div className="flex-1 flex items-center justify-center text-slate-500 text-xs font-bold uppercase">
                  Tidak ada soal ditemukan.
               </div>
            )}
            
            <div className="flex items-center justify-between mt-6 pt-4 border-t border-slate-100">
               <button 
                 disabled={currentQuestionIndex === 0}
                 onClick={() => changeQuestion(currentQuestionIndex - 1)}
                 className="px-4 py-2 rounded border border-slate-300 text-slate-600 text-[11px] font-bold uppercase tracking-wider hover:bg-slate-50 disabled:opacity-50 transition-colors"
               >
                 Soal Sebelumnya
               </button>
               {currentQuestionIndex < questions.length - 1 && (
                  <button 
                   onClick={() => changeQuestion(currentQuestionIndex + 1)}
                   className="px-4 py-2 rounded border border-blue-600 bg-blue-600 text-white text-[11px] font-bold uppercase tracking-wider hover:bg-blue-700 transition-colors"
                  >
                    Soal Selanjutnya
                  </button>
                )}
            </div>
          </div>
        </div>

        {/* Sidebar Nav */}
        <div className={`w-44 sm:w-52 lg:w-64 bg-white border-l border-slate-200 shrink-0 flex-col hidden landscape:flex lg:flex ${
          questions.length > 25 
            ? 'overflow-y-auto [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-slate-200 hover:[&::-webkit-scrollbar-thumb]:bg-slate-300 [&::-webkit-scrollbar-thumb]:rounded-full' 
            : 'overflow-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&::-webkit-scrollbar]:w-0 [&::-webkit-scrollbar]:h-0'
        }`}>
           <div className="p-2.5 sm:p-3 border-b border-slate-100 bg-slate-50/50 flex flex-col space-y-1">
             <h3 className="font-bold text-slate-800 text-[10px] sm:text-[11px] uppercase tracking-wider">Navigasi Soal</h3>
             <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden mt-1 relative">
                <div className="absolute top-0 left-0 bottom-0 bg-blue-500 transition-all" style={{width: `${questions.length ? (Object.keys(answers).length / questions.length) * 100 : 0}%`}} />
             </div>
             <span className="text-[9px] sm:text-[10px] font-bold text-slate-500 text-right">{Object.keys(answers).length} / {questions.length} Dijawab</span>
           </div>
           <div className="p-2 sm:p-3 grid grid-cols-4 sm:grid-cols-5 gap-1 sm:gap-1.5 auto-rows-max">
             {questions.map((q, idx) => {
               const isAnswered = !!answers[q.id!];
               const isCurrent = currentQuestionIndex === idx;
               
               return (
                 <button
                   key={q.id}
                   onClick={() => changeQuestion(idx)}
                   className={`h-7 sm:h-8 rounded flex items-center justify-center font-bold text-[10px] sm:text-[11px] transition-colors ${
                     isCurrent 
                       ? 'ring-1 ring-offset-1 ring-blue-500 bg-blue-600 text-white shadow-sm' 
                       : isAnswered 
                         ? 'bg-blue-50 text-blue-700 border border-blue-200' 
                         : 'bg-white border border-slate-200 text-slate-500 hover:border-slate-300'
                   }`}
                 >
                   {idx + 1}
                 </button>
               )
             })}
           </div>
           
        </div>
      </div>
    </div>
  );
}
