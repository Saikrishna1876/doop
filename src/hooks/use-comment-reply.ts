import type { ElementComment } from '../../shared/types'
import type { Mentionable } from '../../shared/personMentions'
import { useStore, type CommentReplyDraft } from '../lib/store'

/** Rejects when the reply did not land. The draft stays available for retry. */
export type PostReply = (text: string, mentions: string[]) => Promise<unknown>

/** A pinned reply outlives its popover, including a pending send and the IDs
 * behind names picked from the mention list. */
export function useCommentReply({ id, canvasId }: ElementComment, post: PostReply) {
  const draft = useStore((s) => s.commentReplyDrafts[id])
  const update = (change: (current: CommentReplyDraft) => CommentReplyDraft) =>
    useStore.getState().updateCommentReplyDraft(canvasId, id, change)

  async function onSend(mentions: string[]) {
    const state = useStore.getState()
    const current = state.commentReplyDrafts[id]
    if (state.canvas?.id !== canvasId || !current?.text.trim() || current.sending) return
    const pending = { ...current, sending: Symbol(), failed: false }
    update(() => pending)
    try {
      await post(pending.text, mentions)
    } catch {
      update((d) => (d.sending === pending.sending ? { ...d, sending: undefined, failed: true } : d))
      return
    }
    /* The author can keep typing while the request is in flight. Only clear
       the exact draft we sent, and never touch a later request. */
    update((d) => {
      if (d.sending !== pending.sending) return d
      return d === pending ? { text: '', mentions: [] } : { ...d, sending: undefined }
    })
  }

  return {
    reply: draft?.text ?? '',
    failed: draft?.failed,
    sending: !!draft?.sending,
    onSend,
    onChange: (text: string) => update((d) => ({ ...d, text, mentions: text ? d.mentions : [] })),
    persistedPicks: {
      mentions: draft?.mentions ?? [],
      onPick: (mentions: readonly Mentionable[]) => update((d) => ({ ...d, mentions })),
    },
  }
}
