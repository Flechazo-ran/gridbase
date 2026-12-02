"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { PropsWithChildren } from "react";

import {
  ApiClientError,
  authApi,
  type AuthUser,
} from "../services/api-client";

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login(username: string, password: string): Promise<AuthUser>;
  logout(): Promise<void>;
  changePassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<AuthUser>;
  refreshUser(): Promise<AuthUser | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const currentUser = await authApi.me();
      setUser(currentUser);
      return currentUser;
    } catch (error: unknown) {
      setUser(null);
      if (error instanceof ApiClientError && error.status === 401) {
        return null;
      }
      throw error;
    }
  }, []);

  useEffect(() => {
    let active = true;
    void refreshUser()
      .catch(() => null)
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [refreshUser]);

  const login = useCallback(
    async (username: string, password: string): Promise<AuthUser> => {
      const authenticatedUser = await authApi.login(username, password);
      setUser(authenticatedUser);
      return authenticatedUser;
    },
    [],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await authApi.logout();
    } finally {
      setUser(null);
    }
  }, []);

  const changePassword = useCallback(
    async (
      currentPassword: string,
      newPassword: string,
    ): Promise<AuthUser> => {
      const authenticatedUser = await authApi.changePassword(
        currentPassword,
        newPassword,
      );
      setUser(null);
      return authenticatedUser;
    },
    [],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      login,
      logout,
      changePassword,
      refreshUser,
    }),
    [changePassword, loading, login, logout, refreshUser, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
}
