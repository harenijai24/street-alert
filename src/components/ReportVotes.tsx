
import { useState } from 'react'
import { supabase } from '../lib/supabase'

interface ReportVotesProps {
  reportId: string
}

export function ReportVotes({ reportId }: ReportVotesProps) {
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function submitVote(stillBlocked: boolean) {
    if (isSubmitting) return

    setIsSubmitting(true)
    setMessage(null)

    try {
      const { data: sessionData, error: sessionError } =
        await supabase.auth.getSession()

      if (sessionError) throw sessionError

      let userId = sessionData.session?.user.id

      if (!userId) {
        const { data, error } = await supabase.auth.signInAnonymously()

        if (error) throw error
        if (!data.user) {
          throw new Error('Unable to create an anonymous session.')
        }

        userId = data.user.id
      }

      const { error: voteError } = await supabase
        .from('report_votes')
        .insert({
          report_id: reportId,
          voter_id: userId,
          still_blocked: stillBlocked,
        })

      if (voteError) {
        if (voteError.code === '23505') {
          setMessage('You have already voted on this report.')
        } else {
          throw voteError
        }
      } else {
        setMessage('Thanks! Your vote has been recorded.')
      }
    } catch (error) {
      console.error('Vote submission error:', error)

      setMessage(
        error instanceof Error
          ? error.message
          : 'Unable to submit your vote.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="report-votes">
      <p>Is this obstruction still there?</p>

      <button
        type="button"
        disabled={isSubmitting}
        onClick={() => void submitVote(true)}
      >
        {isSubmitting ? 'Submitting...' : 'Still blocked'}
      </button>

      <button
        type="button"
        disabled={isSubmitting}
        onClick={() => void submitVote(false)}
      >
        {isSubmitting ? 'Submitting...' : 'Cleared'}
      </button>

      {message && <p role="status">{message}</p>}
    </div>
  )
}
