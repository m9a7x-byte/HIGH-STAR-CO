import i18n from 'i18next';
const t = i18n.t.bind(i18n);

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { User } from '../types';
import { db } from '../lib/db';
import { supabase } from '../lib/supabase';
import { disablePushNotifications } from '../lib/pushNotifications';
import { SessionConflictOverlay } from '../components/shared/SessionConflictOverlay';
import {
  clearSecureSession,
  ensureSecureSession,
  startSecureSession,
  touchSecureSession,
  validateSecureSession
} from '../lib/sessionSecurity';

import { getPublicIP, getDetailedDeviceInfo } from '../lib/deviceUtils';

interface AuthContextType {
  user: User | null;
  login: (email: string, password?: string) => void;
  logout: () => void;
  updateUser: (user: User) => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};

export const AuthProvider = ({ children }: { children?: React.ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [showSessionConflict, setShowSessionConflict] = useState(false);
  const sessionReplaced = useRef(false);
  const closingDeviceSession = useRef(false);

  const clearAuthState = useCallback(() => {
    clearSecureSession();
    localStorage.removeItem('user_role');
    sessionReplaced.current = false;
    setUser(null);
    setShowSessionConflict(false);
  }, []);

  const logoutCurrentDevice = useCallback(async () => {
    if (closingDeviceSession.current) return;
    closingDeviceSession.current = true;
    try {
      if (sessionReplaced.current) {
        await disablePushNotifications().catch(error => console.warn('Could not disable push on sign-out', error));
      }
      await db.logout();
    } catch (e) {
      console.error('Error ending device session:', e);
    } finally {
      clearAuthState();
      closingDeviceSession.current = false;
    }
  }, [clearAuthState]);

  // Track presence whenever user is set & Enforce Single Session
  useEffect(() => {
    if (user?.id) {
      let active = true;
      let checkingSession = false;

      // 1. Update Presence
      getPublicIP().then(ip => {
        const deviceInfo = getDetailedDeviceInfo();
        const deviceString = JSON.stringify(deviceInfo);
        db.updatePresence(user.id, ip, deviceString).catch(console.error);
      }).catch(console.error);

      const validateAndTouch = () => {
        if (sessionReplaced.current || closingDeviceSession.current) return;
        const result = validateSecureSession(user);
        if (!result.valid) {
          void logoutCurrentDevice();
          return;
        }

        touchSecureSession(user);
      };

      const checkActiveSession = async () => {
        if (sessionReplaced.current || closingDeviceSession.current || checkingSession) return;
        checkingSession = true;
        try {
          const currentSessionId = await db.getActiveSessionId(user.id);
          if (active && !closingDeviceSession.current && currentSessionId !== (user.currentSessionId ?? null)) {
            sessionReplaced.current = true;
            clearSecureSession();
            setShowSessionConflict(true);
          }
        } catch (error) {
          console.error('Error verifying device session:', error);
        } finally {
          checkingSession = false;
        }
      };

      validateAndTouch();

      const activityEvents = ['click', 'keydown', 'pointerdown', 'scroll', 'focus', 'visibilitychange'];
      activityEvents.forEach(eventName => window.addEventListener(eventName, validateAndTouch, { passive: true }));
      window.addEventListener('focus', checkActiveSession);
      window.addEventListener('online', checkActiveSession);
      const sessionTimer = window.setInterval(() => {
        validateAndTouch();
        void checkActiveSession();
      }, 60 * 1000);

      // 2. Subscribe to DB changes to keep current user live and enforce single session
      const unsubscribe = db.subscribe(() => {
        if (sessionReplaced.current || closingDeviceSession.current) return;
        const updatedUser = db.users.find(u => String(u.id) === String(user.id));

        if (updatedUser && (updatedUser.status === 'suspended' || updatedUser.deleted_at)) {
          void logoutCurrentDevice();
          return;
        }

        if (updatedUser && updatedUser.currentSessionId !== user.currentSessionId) {
          void checkActiveSession();
          return;
        }

        if (updatedUser) {
          setUser(prev => {
            if (!prev || String(prev.id) !== String(updatedUser.id)) return prev;
            if (JSON.stringify(prev) === JSON.stringify(updatedUser)) return prev;
            return { ...updatedUser };
          });
        }
      });

      return () => {
        active = false;
        activityEvents.forEach(eventName => window.removeEventListener(eventName, validateAndTouch));
        window.removeEventListener('focus', checkActiveSession);
        window.removeEventListener('online', checkActiveSession);
        window.clearInterval(sessionTimer);
        unsubscribe();
      }
    }
  }, [user?.id, user?.currentSessionId, logoutCurrentDevice]);

  const login = async (email: string, password?: string) => {
    try {
      const user = await db.login(email, password);
      // user setting will trigger the useEffect above
      startSecureSession(user);
      setUser(user);
    } catch (e: any) {
      throw e;
    }
  };

  const logout = async () => {
    if (sessionReplaced.current) return logoutCurrentDevice();
    if (user?.id) {
      await disablePushNotifications().catch(error => console.warn('Could not disable push on sign-out', error));
      try {
        // Log Logout Event
        db.logActivity(user.id, t('batch4.txt_gq12fh_6964'), 'AUTH', t('batch4.txt_0zflf9_6964')).catch(console.error);

        // Best effort to mark offline
        // Check if setOffline exists before calling to prevent crash during hot-reload/updates
        if (typeof db.setOffline === 'function') {
          await db.setOffline(user.id, user.currentSessionId);
        }
      } catch (e) {
        console.error('Error marking offline:', e);
      }
    }

    await logoutCurrentDevice();
  };

  const updateUser = (updatedUser: User) => {
    if (updatedUser) {
      ensureSecureSession(updatedUser);
      setUser(updatedUser);
    }
  };

  // Restore session on mount to persist login state across app restarts
  useEffect(() => {
    const restoreUserSession = async () => {
      try {
        const restoredUser = await db.restoreSession();
        if (restoredUser) {
          const result = validateSecureSession(restoredUser);
          if (result.valid) {
            setUser(restoredUser);
          } else {
            await logoutCurrentDevice();
          }
        }
      } catch (e) {
        console.error('Failed to restore session:', e);
      }
    };
    
    restoreUserSession();
    
    const { data: { subscription } } = supabase.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') {
        clearAuthState();
      }
    });
    
    return () => {
      subscription.unsubscribe();
    };
  }, [clearAuthState, logoutCurrentDevice]);

  return (
    <AuthContext.Provider value={{ user, login, logout, updateUser }}>
      {children}
      {showSessionConflict && (
        <SessionConflictOverlay onLogout={logoutCurrentDevice} />
      )}
    </AuthContext.Provider>
  );
};
