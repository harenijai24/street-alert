import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'

let inFlightSessionPromise: Promise<Session> | null = null

/** Converts unknown authentication errors into a clear, user-facing message. */
export function getAuthErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message
  }
  return 'Unable to authenticate right now. Please try again.'
}

/**
 * Ensures an authenticated Supabase session exists, signing in anonymously
 * when no session is present. Deduplicates concurrent calls on app startup.
 */
export function ensureAuthenticatedSession(): Promise<Session> {
  if (inFlightSessionPromise) {
    return inFlightSessionPromise
  }

  inFlightSessionPromise = (async () => {
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getSession()

    if (sessionError) {
      throw new Error(`Authentication check failed: ${sessionError.message}`)
    }

    if (sessionData.session?.user) {
      return sessionData.session
    }

    const { data: signInData, error: signInError } =
      await supabase.auth.signInAnonymously()

    if (signInError) {
      throw new Error(`Anonymous sign-in failed: ${signInError.message}`)
    }

    if (!signInData.session?.user) {
      throw new Error(
        'Anonymous sign-in did not return an active session. Please try again.',
      )
    }

    return signInData.session
  })().finally(() => {
    inFlightSessionPromise = null
  })

  return inFlightSessionPromise
}
