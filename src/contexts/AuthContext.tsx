import React, { createContext, useContext, useEffect, useState } from 'react';
import { User, onAuthStateChanged, signOut, signInAnonymously, sendPasswordResetEmail, updatePassword, fetchSignInMethodsForEmail, EmailAuthProvider, reauthenticateWithCredential, setPersistence, browserSessionPersistence } from 'firebase/auth';
import { auth } from '../lib/firebase';
import { StudentPortalProfile } from '../types';

const PORTAL_PROFILE_KEY = 'cbt_student_portal_profile';

const readStoredPortalProfile = (): StudentPortalProfile | null => {
  try {
    const raw = sessionStorage.getItem(PORTAL_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.studentName === 'string' && typeof parsed.className === 'string') {
      return parsed as StudentPortalProfile;
    }
    return null;
  } catch {
    return null;
  }
};

interface AuthContextType {
  user: any; // Allow the user state to hold either standard Firebase User or our custom mock student user object
  isAdmin: boolean;
  loading: boolean;
  studentProfile: StudentPortalProfile | null;
  setStudentPortalProfile: (profile: StudentPortalProfile | null) => void;
  loginAsStudent: () => Promise<string>;
  logout: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  changePassword: (newPassword: string) => Promise<void>;
  reauthenticate: (password: string) => Promise<void>;
  checkEmailExists: (email: string) => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<any>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [studentProfile, setStudentProfile] = useState<StudentPortalProfile | null>(() => readStoredPortalProfile());

  const setStudentPortalProfile = (profile: StudentPortalProfile | null) => {
    setStudentProfile(profile);
    try {
      if (profile) {
        sessionStorage.setItem(PORTAL_PROFILE_KEY, JSON.stringify(profile));
        if (profile.studentPhoto) {
          sessionStorage.setItem('cbt_student_photo', profile.studentPhoto);
        }
      } else {
        sessionStorage.removeItem(PORTAL_PROFILE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    let resolved = false;
    const safetyTimer = setTimeout(() => {
      if (!resolved) {
        const localStudent = sessionStorage.getItem('cbt_student_user');
        if (localStudent) {
          try {
            const parsed = JSON.parse(localStudent);
            setUser(parsed);
            setIsAdmin(false);
          } catch {
            setUser(null);
            setIsAdmin(false);
          }
        }
        setLoading(false);
      }
    }, 5000);

    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      resolved = true;
      clearTimeout(safetyTimer);

      if (currentUser) {
        // If this tab already fell back to a local student UID (due to Auth timeout),
        // do not overwrite it with a late-resolving anonymous Firebase UID.
        if (currentUser.isAnonymous) {
          const localStudent = sessionStorage.getItem('cbt_student_user');
          if (localStudent) {
            try {
              const parsed = JSON.parse(localStudent);
              if (parsed?.uid) {
                setUser(parsed);
                setIsAdmin(false);
                setLoading(false);
                return;
              }
            } catch {
              // ignore parse error and use currentUser
            }
          }
        }

        setUser(currentUser);
        if (!currentUser.isAnonymous) {
          setIsAdmin(true);
          setStudentPortalProfile(null);
        } else {
          setIsAdmin(false);
        }
        setLoading(false);
      } else {
        // Fallback check: if there is a local student custom session in this tab, recover it
        const localStudent = sessionStorage.getItem('cbt_student_user');
        if (localStudent) {
          try {
            const parsed = JSON.parse(localStudent);
            setUser(parsed);
            setIsAdmin(false);
          } catch {
            setUser(null);
            setIsAdmin(false);
          }
        } else {
          setUser(null);
          setIsAdmin(false);
        }
        setLoading(false);
      }
    });
    return () => {
      clearTimeout(safetyTimer);
      unsubscribe();
    };
  }, []);

  const loginAsStudent = async (): Promise<string> => {
    let timedOut = false;
    try {
      const signInPromise = (async () => {
        await setPersistence(auth, browserSessionPersistence).catch(() => {});
        const credential = await signInAnonymously(auth);
        if (!timedOut) {
          sessionStorage.removeItem('cbt_student_user');
          setUser(credential.user);
          setIsAdmin(false);
        }
        return credential.user.uid;
      })();

      const timeoutPromise = new Promise<string>((_, reject) => {
        setTimeout(() => {
          timedOut = true;
          reject(new Error('Firebase Auth timeout'));
        }, 3500);
      });

      return await Promise.race([signInPromise, timeoutPromise]);
    } catch (err: any) {
      console.warn("Firebase Anonymous Sign-In failed or timed out. Falling back to custom client-side student session:", err);
      
      // Let's check if there's already a persistent user in this tab
      const existingLocal = sessionStorage.getItem('cbt_student_user');
      if (existingLocal) {
        try {
          const parsed = JSON.parse(existingLocal);
          setUser(parsed);
          setIsAdmin(false);
          return parsed.uid;
        } catch {
          // ignore error
        }
      }

      // Generate a persistent, random, collision-resistant UID for the student session in this tab
      const uid = 'stud_' + Math.random().toString(36).substring(2, 11) + Date.now().toString(36);
      const mockUser = {
        uid,
        isAnonymous: true,
        displayName: 'Siswa'
      };
      sessionStorage.setItem('cbt_student_user', JSON.stringify(mockUser));
      setUser(mockUser);
      setIsAdmin(false);
      return uid;
    }
  };

  const resetPassword = async (email: string) => {
    return sendPasswordResetEmail(auth, email);
  };

  const changePassword = async (newPassword: string) => {
    if (auth.currentUser) {
      return updatePassword(auth.currentUser, newPassword);
    }
    throw new Error('No user logged in');
  };

  const reauthenticate = async (password: string) => {
    console.log("Attempting reauthentication for:", auth.currentUser?.email);
    if (auth.currentUser && auth.currentUser.email) {
      const credential = EmailAuthProvider.credential(auth.currentUser.email, password);
      try {
        const result = await reauthenticateWithCredential(auth.currentUser, credential);
        console.log("Reauthentication successful", result);
        return result;
      } catch (err: any) {
        console.error("Reauthentication failed", err);
        throw err;
      }
    }
    console.error("Reauthentication failed: No user or email");
    throw new Error('Cannot reauthenticate');
  };

  const checkEmailExists = async (email: string) => {
    try {
      const methods = await fetchSignInMethodsForEmail(auth, email);
      return methods.length > 0;
    } catch (err) {
      console.warn("Check email exists fallback", err);
      return false; // Safely return false if disabled/fails
    }
  };

  const logout = async () => {
    sessionStorage.removeItem('cbt_student_user');
    sessionStorage.removeItem('just_logged_in_student');
    sessionStorage.removeItem('just_logged_in_admin');
    sessionStorage.removeItem(PORTAL_PROFILE_KEY);
    sessionStorage.removeItem('cbt_active_session_id');
    sessionStorage.removeItem('cbt_active_session_data');
    sessionStorage.removeItem('cbt_student_photo');
    setStudentProfile(null);
    await signOut(auth).catch(() => {});
    setUser(null);
    setIsAdmin(false);
  };

  return (
    <AuthContext.Provider value={{ user, isAdmin, loading, studentProfile, setStudentPortalProfile, loginAsStudent, logout, resetPassword, changePassword, reauthenticate, checkEmailExists }}>
      {!loading && children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
