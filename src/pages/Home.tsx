import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { db, auth, withFirestoreTimeout } from '../lib/firebase';
import { collection, query, where, getDocs, getDoc, doc } from 'firebase/firestore';
import { signInWithEmailAndPassword, setPersistence, browserSessionPersistence } from 'firebase/auth';
import { Setting, Subject, Exam, StudentRecord, Class, StudentPortalProfile, StudentPortalClassMatch } from '../types';
import { ShieldAlert, ArrowRight, Loader2, UserCircle, KeyRound, CheckCircle2, Key, Eye, EyeOff } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import brandLogo from '../assets/images/logo1.png';
import { getStudentName, getStudentPin, getStudentPhoto } from '../utils/studentUtils';

const normalizeStudentName = (val: string): string =>
  val.trim().replace(/\s+/g, ' ').toUpperCase();

export default function Home() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const examIdFromUrl = searchParams.get('e');
  const codeFromUrl = searchParams.get('c');
  const hasStudentLink = !!(examIdFromUrl || codeFromUrl);

  const { user, isAdmin, studentProfile, setStudentPortalProfile, loginAsStudent, resetPassword, checkEmailExists } = useAuth();
  const [activeTab, setActiveTab] = useState<'student' | 'admin' | 'forgot_password'>('student');
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  // Auto redirect logged in admin to /admin, or logged in student to /student
  useEffect(() => {
    if (user && isAdmin) {
      navigate('/admin', { replace: true });
    } else if (studentProfile && !isAdmin) {
      const qs = searchParams.toString();
      const target = hasStudentLink ? `/student/ujian${qs ? '?' + qs : ''}` : '/student';
      navigate(target, { replace: true });
    }
  }, [user, isAdmin, studentProfile, navigate, hasStudentLink, searchParams]);

  // Data
  const [setting, setSetting] = useState<Setting | null>(null);

  // Student Login Form State (manual name + PIN from Manajemen Kelas)
  const [studentName, setStudentName] = useState('');
  const [studentPassword, setStudentPassword] = useState('');
  const [showStudentPassword, setShowStudentPassword] = useState(false);

  // Admin Form State
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [resetEmail, setResetEmail] = useState('');

  // Specific Exam info based on URL invite link
  const [linkedExam, setLinkedExam] = useState<Exam | null>(null);
  const [linkedSubjectName, setLinkedSubjectName] = useState<string>('');

  // Fetch invited exam details once if URL has ?e= or ?c=
  useEffect(() => {
    const targetCode = codeFromUrl || examIdFromUrl;
    if (!targetCode) return;

    let cancelled = false;
    const loadLinkedExam = async () => {
      try {
        const snap = await withFirestoreTimeout(
          getDocs(query(collection(db, 'exams'), where('isActive', '==', true))),
          8000
        );
        if (cancelled) return;
        const matched = snap.docs
          .map(d => ({ id: d.id, ...d.data() } as Exam))
          .find(e => e.id === targetCode || e.shortCode === targetCode || e.id?.substring(0, 6) === targetCode);

        if (matched) {
          setLinkedExam(matched);
          if (matched.subjectId) {
            getDoc(doc(db, 'subjects', matched.subjectId))
              .then(subSnap => {
                if (!cancelled && subSnap.exists()) {
                  setLinkedSubjectName((subSnap.data() as Subject).name || '');
                }
              })
              .catch(() => {});
          }
          if (matched.adminId) {
            getDoc(doc(db, 'settings', matched.adminId))
              .then(setSnap => {
                if (!cancelled && setSnap.exists()) {
                  setSetting(setSnap.data() as Setting);
                }
              })
              .catch(() => {});
          }
        }
      } catch (err) {
        console.warn('Gagal memuat link ujian:', err);
      }
    };

    loadLinkedExam();
    return () => {
      cancelled = true;
    };
  }, [examIdFromUrl, codeFromUrl]);



  const handleAdminEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminEmail || !adminPassword) {
      setErrorMessage('Harap isi Email dan Password.');
      return;
    }
    setLoading(true);
    setErrorMessage('');
    try {
      await setPersistence(auth, browserSessionPersistence);
      await signInWithEmailAndPassword(auth, adminEmail, adminPassword);
      setLoading(false);
      navigate('/admin');
    } catch (error: any) {
      const code = error?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/user-not-found' || code === 'auth/invalid-email') {
        setErrorMessage('Email atau Password yang Anda masukkan tidak sesuai.');
      } else if (code === 'auth/too-many-requests') {
        setErrorMessage('Akses diblokir sementara karena terlalu banyak percobaan login yang gagal. Silakan coba lagi nanti.');
      } else {
        setErrorMessage('Email atau Password salah.');
      }
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetEmail) {
      setErrorMessage('Harap masukkan alamat email.');
      return;
    }
    setLoading(true);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      // Per the user request, if the email does not exist, throw an alert.
      const exists = await checkEmailExists(resetEmail);
      if (!exists) {
        setErrorMessage('Email yang dimasukkan tidak terdaftar.');
        setLoading(false);
        return;
      }
      
      await resetPassword(resetEmail);
      setSuccessMessage('Tautan reset password telah dikirim ke email Anda.');
      setResetEmail('');
    } catch (error: any) {
      console.error(error);
      setErrorMessage('Gagal mengirim tautan reset password atau email tidak terdaftar.');
    } finally {
      setLoading(false);
    }
  };

  const handleStudentLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const enteredName = normalizeStudentName(studentName);
    const enteredPin = studentPassword.trim();

    if (!enteredName || !enteredPin) {
      setErrorMessage('Harap masukkan Nama Lengkap Siswa dan Password / PIN.');
      return;
    }

    try {
      setLoading(true);
      setErrorMessage('');

      // Load classes from Manajemen Kelas (scoped by adminId when invited via exam link)
      const classesQuery = linkedExam?.adminId
        ? query(collection(db, 'classes'), where('adminId', '==', linkedExam.adminId))
        : collection(db, 'classes');

      const classesSnap = await withFirestoreTimeout(
        getDocs(classesQuery),
        12000,
        'Waktu koneksi habis saat memeriksa data kelas. Silakan coba lagi.'
      );

      interface CandidateMatch extends StudentPortalClassMatch {
        matchedName: string;
        createdAt: number;
      }

      const nameMatches: CandidateMatch[] = [];

      classesSnap.docs.forEach(classDoc => {
        const classData = classDoc.data() as Class;
        const students = Array.isArray(classData.students) ? classData.students : [];
        students.forEach((rec: string | StudentRecord) => {
          const recName = normalizeStudentName(getStudentName(rec));
          if (recName && recName === enteredName) {
            nameMatches.push({
              matchedName: getStudentName(rec),
              adminId: classData.adminId,
              className: classData.name || 'Tidak Diketahui',
              classId: classDoc.id,
              pin: getStudentPin(rec),
              nisn: typeof rec === 'object' ? rec.nisn : undefined,
              studentPhoto: getStudentPhoto(rec),
              createdAt: classData.createdAt || 0,
            });
          }
        });
      });

      if (nameMatches.length === 0) {
        setErrorMessage('Nama lengkap siswa tidak ditemukan pada data Manajemen Kelas. Pastikan penulisan nama lengkap sudah benar.');
        return;
      }

      const pinMatches = nameMatches.filter(
        m => m.pin.trim() === enteredPin
      );

      if (pinMatches.length === 0) {
        setErrorMessage('Password / PIN siswa tidak sesuai. Periksa kembali PIN pada kartu ujian atau hubungi guru Anda.');
        return;
      }

      // Prioritize match from linkedExam admin or record with photo
      pinMatches.sort((a, b) => {
        if (linkedExam?.adminId) {
          if (a.adminId === linkedExam.adminId && b.adminId !== linkedExam.adminId) return -1;
          if (b.adminId === linkedExam.adminId && a.adminId !== linkedExam.adminId) return 1;
        }
        if (a.studentPhoto && !b.studentPhoto) return -1;
        if (b.studentPhoto && !a.studentPhoto) return 1;
        return b.createdAt - a.createdAt;
      });

      const primary = pinMatches[0];
      const portalProfile: StudentPortalProfile = {
        studentName: primary.matchedName,
        className: primary.className,
        classId: primary.classId,
        pin: primary.pin,
        nisn: primary.nisn,
        studentPhoto: primary.studentPhoto,
        adminId: primary.adminId,
        matchedProfiles: pinMatches.map(m => ({
          adminId: m.adminId,
          className: m.className,
          classId: m.classId,
          studentPhoto: m.studentPhoto,
          pin: m.pin,
          nisn: m.nisn,
        })),
      };

      await loginAsStudent();
      setStudentPortalProfile(portalProfile);

      const qs = searchParams.toString();
      if (hasStudentLink) {
        navigate(`/student/ujian${qs ? '?' + qs : ''}`, { replace: true });
      } else {
        navigate('/student', { replace: true });
      }
    } catch (err: any) {
      console.error('Student login error:', err);
      setErrorMessage(err?.message || 'Gagal masuk ke halaman murid. Silakan coba lagi.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-slate-50 flex flex-col items-center justify-center p-4 sm:p-6 lg:p-8 font-sans relative overflow-hidden">
      {/* Subtle background decoration */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[800px] h-[400px] bg-blue-50 rounded-full blur-[100px] opacity-50 pointer-events-none -z-0"></div>

      <div className="w-full max-w-md bg-white rounded-[2rem] shadow-xl border border-slate-100 p-8 sm:p-10 relative z-10">
        
        {/* Top Branding Section */}
        <div className="flex flex-col items-center text-center mb-8">
          <motion.div 
            initial={{ scale: 0.45, opacity: 0, rotate: -12 }}
            animate={{ scale: 1, opacity: 1, rotate: 0 }}
            transition={{ 
              type: "spring", 
              stiffness: 150, 
              damping: 14, 
              delay: 0.1 
            }}
            className="w-24 h-24 bg-white border border-slate-200 shadow-xl rounded-2xl p-1 flex items-center justify-center mb-5 overflow-hidden relative"
          >
            {/* Glow Menyapu (Glow Sweep overlay) */}
            <motion.div
              className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-blue-400/25 via-white/80 via-blue-400/25 to-transparent z-10 pointer-events-none"
              initial={{ left: '-100%', skewX: -20 }}
              animate={{ left: '200%', skewX: -20 }}
              transition={{
                repeat: Infinity,
                repeatType: "loop",
                duration: 2.2,
                ease: "easeInOut",
                repeatDelay: 1.5
              }}
            />
            {/* Continuous subtle inner glow pulse */}
            <motion.div
              className="absolute inset-0 bg-blue-500/5 z-0 pointer-events-none"
              animate={{ opacity: [0.08, 0.28, 0.08] }}
              transition={{
                duration: 3,
                repeat: Infinity,
                ease: "easeInOut"
              }}
            />
            <motion.img 
              src={brandLogo} 
              alt="Exam Pro Plus" 
              className="w-full h-full object-contain relative z-5" 
              referrerPolicy="no-referrer"
              animate={{
                scale: [0.95, 1, 0.95],
                rotate: [0, 0.5, 0, -0.5, 0]
              }}
              transition={{
                scale: {
                  duration: 5,
                  repeat: Infinity,
                  ease: "easeInOut"
                },
                rotate: {
                  duration: 8,
                  repeat: Infinity,
                  ease: "easeInOut"
                }
              }}
            />
          </motion.div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 uppercase">
            Exam Pro Plus
          </h1>
          <p className="text-slate-500 mt-2 text-[11px] px-4 font-bold uppercase tracking-wider opacity-60">
            {setting?.schoolSlogan || 'Professional Digital Assessment System'}
          </p>
        </div>

        {/* Admin Login Box Removed */}

        {errorMessage && (
          <div className="mb-6 p-3.5 bg-red-50 border border-red-100 text-red-600 rounded-xl text-sm justify-center flex items-center space-x-2 animate-in fade-in slide-in-from-top-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span className="font-medium">{errorMessage}</span>
          </div>
        )}
        
        {successMessage && (
          <div className="mb-6 p-3.5 bg-emerald-50 border border-emerald-100 text-emerald-600 rounded-xl text-sm justify-center flex items-center space-x-2 animate-in fade-in slide-in-from-top-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="font-medium">{successMessage}</span>
          </div>
        )}

        <div className="relative">
          <AnimatePresence mode="wait">
            {activeTab === 'student' && (
              <motion.form 
                key="student"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
                className="space-y-5"
                onSubmit={handleStudentLogin}
                autoComplete="off"
                data-lpignore="true"
                data-form-type="other"
              >
                <div className="mb-2 text-center">
                  <h2 className="text-xs font-bold text-blue-600 uppercase tracking-widest">
                    Portal Login Murid
                  </h2>
                </div>

                {linkedExam ? (
                  <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-4 mb-4 text-center">
                    <p className="text-[11px] font-bold text-blue-600 uppercase tracking-wider mb-1">Undangan Ujian Aktif</p>
                    <h3 className="text-base font-bold text-slate-900 leading-tight">{linkedExam.title}</h3>
                    <p className="text-xs font-medium text-slate-600 mt-1">
                      {linkedSubjectName} · {linkedExam.targetClass || 'Peserta Umum'}
                    </p>
                  </div>
                ) : (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 mb-4 text-center">
                    <p className="text-xs font-medium text-slate-600">
                      Masuk menggunakan Nama Lengkap dan Password / PIN siswa yang terdaftar di kelas Anda.
                    </p>
                  </div>
                )}

                <div className="space-y-4">
                  {/* Nama Lengkap Siswa (Manual Input) */}
                  <div>
                    <label htmlFor="student_fullname_input" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                      Nama Lengkap Siswa
                    </label>
                    <div className="relative">
                      <UserCircle className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                      <input
                        id="student_fullname_input"
                        type="text"
                        name="student_portal_fullname"
                        autoComplete="off"
                        data-lpignore="true"
                        value={studentName}
                        onChange={(e) => setStudentName(e.target.value.toUpperCase())}
                        placeholder="TULIS NAMA LENGKAP ANDA..."
                        className="w-full pl-11 pr-4 py-3.5 bg-slate-50 border border-slate-200 rounded-xl outline-none transition-all font-bold text-xs uppercase tracking-wider text-slate-800 placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 focus:bg-white"
                      />
                    </div>
                  </div>

                  {/* Password / PIN Siswa */}
                  <div>
                    <label htmlFor="student_pin_input" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                      Password / PIN Siswa
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-amber-500" />
                      <input
                        id="student_pin_input"
                        type={showStudentPassword ? "text" : "password"}
                        name="student_portal_pin"
                        autoComplete="one-time-code"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-bwignore="true"
                        value={studentPassword}
                        onChange={(e) => setStudentPassword(e.target.value)}
                        placeholder="MASUKKAN PASSWORD / PIN SISWA..."
                        className="w-full pl-11 pr-11 py-3.5 bg-slate-50 border border-slate-200 rounded-xl outline-none transition-all font-mono font-bold text-xs tracking-wider text-slate-800 placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 focus:bg-white"
                        maxLength={20}
                      />
                      <button
                        type="button"
                        onClick={() => setShowStudentPassword(!showStudentPassword)}
                        className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer p-1"
                        title={showStudentPassword ? "Sembunyikan Password" : "Tampilkan Password"}
                      >
                        {showStudentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || !studentName.trim() || !studentPassword.trim()}
                  className="w-full mt-6 bg-blue-600 hover:bg-blue-700 text-white font-bold py-3.5 rounded-xl flex items-center justify-center space-x-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-md hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
                >
                  {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : (
                    <>
                      <span>MASUK HALAMAN MURID</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </motion.form>
            )}
            
            {activeTab === 'admin' && (
              <motion.form 
                key="admin"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
                onSubmit={handleAdminEmailLogin}
                className="space-y-5"
                autoComplete="off"
                data-lpignore="true"
              >
                {/* Honeypot fields to absorb browser autocompletion and cached emails */}
                <input style={{ display: 'none' }} type="email" name="fake_admin_email_field_autofill" tabIndex={-1} aria-hidden="true" value="" readOnly />
                <input style={{ display: 'none' }} type="password" name="fake_admin_password_field_autofill" tabIndex={-1} aria-hidden="true" value="" readOnly />

                <div className="mb-2 text-center">
                  <h2 className="text-xs font-bold text-slate-800 uppercase tracking-widest flex items-center justify-center">
                    <span className="w-1.5 h-1.5 bg-slate-800 rounded-full mr-1.5 animate-pulse"></span>
                    Portal Login Admin / Proktor
                  </h2>
                </div>

                <div>
                  <label htmlFor="admin_email_input" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">Email</label>
                  <input 
                    id="admin_email_input"
                    autoComplete="new-password"
                    data-lpignore="true"
                    type="email" 
                    name="admin_login_user_email"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    placeholder="email@sekolah.com"
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all focus:bg-white text-sm"
                  />
                </div>
                <div>
                  <div className="flex justify-between items-center mb-1.5">
                    <label htmlFor="admin_password_input" className="block text-xs font-bold text-slate-700 uppercase tracking-wider">Password</label>
                    <button
                      type="button"
                      onClick={() => {
                         setActiveTab('forgot_password');
                         setErrorMessage('');
                         setSuccessMessage('');
                         setResetEmail(adminEmail);
                      }}
                      className="text-[10px] text-blue-600 font-bold hover:underline"
                    >
                      Lupa password?
                    </button>
                  </div>
                  <div className="relative">
                    <input 
                      id="admin_password_input"
                      autoComplete="new-password"
                      data-lpignore="true"
                      type={showAdminPassword ? "text" : "password"}
                      name="admin_login_user_pass"
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full pl-4 pr-11 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all focus:bg-white text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAdminPassword(!showAdminPassword)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer p-1"
                      title={showAdminPassword ? "Sembunyikan password" : "Lihat password"}
                    >
                      {showAdminPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                
                <button 
                  type="submit"
                  disabled={loading}
                  className="w-full mt-4 bg-slate-900 hover:bg-slate-800 text-white font-bold tracking-wide py-3.5 rounded-xl flex items-center justify-center space-x-2 transition-all disabled:opacity-50 shadow hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
                >
                  {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : <span>Login sebagai Admin</span>}
                </button>

                <div className="pt-5 border-t border-slate-100 flex justify-center mt-6">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('student');
                      setErrorMessage('');
                      setSuccessMessage('');
                    }}
                    className="text-[11px] font-extrabold text-slate-400 hover:text-slate-600 hover:underline transition-all uppercase tracking-wider cursor-pointer"
                  >
                    ← Kembali ke Login Siswa
                  </button>
                </div>
              </motion.form>
            )}

            {activeTab === 'forgot_password' && (
              <motion.form 
                key="forgot"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
                onSubmit={handleForgotPassword}
                className="space-y-5"
                autoComplete="off"
                data-lpignore="true"
              >
                {/* Honeypot field for forgot password email */}
                <input style={{ display: 'none' }} type="email" name="fake_forgot_email_field_autofill" tabIndex={-1} aria-hidden="true" value="" readOnly />

                <div className="mb-2 text-center flex flex-col items-center">
                  <div className="w-12 h-12 bg-blue-50 rounded-full flex items-center justify-center mb-3">
                     <KeyRound className="w-6 h-6 text-blue-500" />
                  </div>
                  <h2 className="text-sm font-bold text-slate-800 uppercase tracking-widest">
                    Reset Password
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">Masukkan email terdaftar Anda</p>
                </div>

                <div>
                  <label htmlFor="reset_email_input" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">Email Akun</label>
                  <input 
                    id="reset_email_input"
                    autoComplete="new-password"
                    data-lpignore="true"
                    type="email" 
                    name="admin_reset_user_email"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="email@sekolah.com"
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all focus:bg-white text-sm"
                  />
                </div>
                
                <button 
                  type="submit"
                  disabled={loading}
                  className="w-full mt-4 bg-blue-600 hover:bg-blue-700 text-white font-bold tracking-wide py-3.5 rounded-xl flex items-center justify-center space-x-2 transition-all disabled:opacity-50 shadow hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
                >
                  {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : <span>Kirim Tautan Reset</span>}
                </button>

                <div className="pt-5 border-t border-slate-100 flex justify-center mt-6">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('admin');
                      setErrorMessage('');
                      setSuccessMessage('');
                    }}
                    className="text-[11px] font-extrabold text-slate-400 hover:text-slate-600 hover:underline transition-all uppercase tracking-wider cursor-pointer"
                  >
                    ← Kembali ke halaman Login
                  </button>
                </div>
              </motion.form>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Floating Key Icon Button in bottom-right corner for Admin / Proktor Login */}
      <button
        type="button"
        onClick={() => {
          setActiveTab(activeTab === 'admin' ? 'student' : 'admin');
          setErrorMessage('');
          setSuccessMessage('');
        }}
        title={activeTab === 'admin' ? 'Kembali ke Portal Siswa' : 'Masuk Portal Admin / Proktor'}
        aria-label="Portal Admin"
        className="fixed bottom-4 right-4 sm:bottom-5 sm:right-5 z-50 p-2.5 rounded-xl text-slate-300 hover:text-blue-600 hover:bg-white/90 hover:border-blue-200 hover:shadow-lg hover:shadow-blue-500/25 active:scale-95 transition-all duration-300 border border-transparent cursor-pointer group"
      >
        <Key className="w-4 h-4 text-slate-300/80 group-hover:text-blue-600 transition-colors duration-300 filter group-hover:drop-shadow-[0_0_6px_rgba(37,99,235,0.7)]" />
      </button>

    </div>
  );
}
