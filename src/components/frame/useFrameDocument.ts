import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { withFontFaces } from '../../../shared/fonts'
import type { Frame } from '../../../shared/types'
import { withWebFontLinks } from '../../../shared/webFonts'
import { canvasFonts } from '../../lib/customFonts'
import { editorSession } from '../../lib/editorSession'
import { noteFrameDocument, requestFrame } from '../../lib/frameBridge'
import { composeFrame, frameSource, useComposedFrame } from '../../lib/frameCompose'
import { commitFrameEdit } from '../../lib/frameMutations'
import { useStore } from '../../lib/store'
import { isTemporaryFrame } from './frameDuplicate'
import { useFrameRuntime } from './useFrameRuntime'

/** Re-render the iframe at most every `ms` — keeps streaming chunk updates smooth. */
function useThrottledValue<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  const last = useRef(0)
  useEffect(() => {
    const wait = Math.max(0, last.current + ms - Date.now())
    const t = window.setTimeout(() => {
      last.current = Date.now()
      setV(value)
    }, wait)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return v
}

interface FrameDocumentOptions {
  frame: Frame
  layoutZoom: number
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  surfaceRef: React.RefObject<HTMLDivElement | null>
  streaming: boolean
  editing: boolean
  suspendPost: boolean
}

/** Keep posted documents and locally serialized edits in the same sequence. */
export function useFrameDocument({
  frame,
  layoutZoom,
  iframeRef,
  surfaceRef,
  streaming,
  editing,
  suspendPost,
}: FrameDocumentOptions) {
  const html = useThrottledValue(frame.html, 150)
  /* the store holds the frame's source: the canvas's component stylesheets and token
     values are composed in here, so they follow the store with no frame update */
  const { html: composed, shared } = useComposedFrame(html, { partial: streaming })
  const localHtml = useRef<string | null>(null)
  /* what the canvas supplied to the document the runtime shows (`shared` of its last post) */
  const shownShared = useRef<string | null>(null)
  // A posted document is not ready for hit testing until the iframe has
  // acknowledged it. Inline edits already live there and set this on save.
  const htmlRequest = useRef(0)
  const [runtimeDocument, setRuntimeDocument] = useState<{ html: string; request: number } | null>(null)
  /* the markup the document last showed, superseded posts included */
  const [shownHtml, setShownHtml] = useState<string | null>(null)
  // The next batch can arrive before Chrome has even started these iframes.
  // Count only first loads, and release the slot on a page switch too.
  const starting = shownHtml === null
  useLayoutEffect(() => {
    if (!starting) return
    const { startingFrames } = editorSession()
    startingFrames.set(frame.id, performance.now())
    return () => {
      startingFrames.delete(frame.id)
    }
  }, [frame.id, starting])
  /* the saved source of the runtime's last edit when the save changed it (a
     hosted font's link added), and which edit it was built from: sent back
     in, the runtime takes it only if it has made no edit since */
  const savedEdit = useRef<{ html: string; edit: number } | null>(null)

  /* serialized edits stream out of the iframe; save through the human path */
  function saveEdited(serialized: string, discrete: boolean, edit: number | null) {
    if (isTemporaryFrame(frame.id)) return
    /* the runtime's document carries what was composed into it (component stylesheets,
         token values): the store, the undo history and the server get its source */
    const edited = frameSource(serialized)
    // The runtime already has this document. Echoing it through the HTML
    // throttle can overwrite a newer style edit still waiting to save.
    localHtml.current = edited
    setRuntimeDocument({ html: edited, request: ++htmlRequest.current })
    setShownHtml(edited)
    noteFrameDocument(frame.id, edited)
    /* a newly used library font brings its @font-face along, a hosted one
         its stylesheet link; the saved
         document then differs from the runtime's, so the post effect sends
         it back in and the face loads at once */
    const library = canvasFonts()
    /* the font scan reads the composed document, so a family named through a font
         token or a component's rules is seen; only the faces stay in the source */
    const html = frameSource(withWebFontLinks(withFontFaces(composeFrame(edited), library), library))
    savedEdit.current = html !== edited && edit !== null ? { html, edit } : null
    const before = useStore.getState().canvas?.frames.find((f) => f.id === frame.id)?.html
    if (before !== undefined) commitFrameEdit(frame.id, { html: before }, { html }, discrete)
  }

  const runtime = useFrameRuntime({
    frame,
    layoutZoom,
    iframeRef,
    surfaceRef,
    onEdit: saveEdited,
    onReady() {
      // The new document counts edits from zero again.
      savedEdit.current = null
    },
  })
  const { runtimeReady } = runtime
  useEffect(() => {
    if (!runtimeReady || editing || suspendPost || html !== frame.html) return
    /* This render is behind the frame: effects run in a later task than their render, and
       the runtime's next edit can be saved in between. `localHtml` is that newer edit's by
       now, so the check below would take this document for someone else's and post it,
       putting the older document back over the edit in the runtime (and a later edit, made
       on that, would save without it). The render that follows has the frame as it is. */
    const live = useStore.getState().canvas?.frames.find((f) => f.id === frame.id)
    if (live && live.html !== frame.html) return
    /* the runtime made this document itself (an edit), and the canvas's styles in it are current */
    if (html === localHtml.current && shared === shownShared.current) return
    const basis = savedEdit.current?.html === html ? savedEdit.current.edit : undefined
    savedEdit.current = null
    localHtml.current = null
    shownShared.current = shared
    const request = ++htmlRequest.current
    noteFrameDocument(frame.id, null)
    let cancelled = false
    void requestFrame(frame.id, 'doop:html', { html: composed, basis }).then((reply) => {
      /* outdated: the runtime has edited since; that edit's save comes back instead */
      if (!reply || reply.outdated) return
      /* the runtime shows documents in the order they were posted: a crop
         being dragged follows each one, even one a newer post overtakes */
      setShownHtml(html)
      if (request !== htmlRequest.current) return
      /* the runtime shows it whether or not this effect is still current */
      noteFrameDocument(frame.id, html)
      if (!cancelled) setRuntimeDocument({ html, request })
    })
    return () => {
      cancelled = true
    }
  }, [runtimeReady, html, composed, shared, frame.html, frame.id, editing, suspendPost])

  // The same HTML can be posted twice. A hit test must wait for the latest acknowledgement.
  const isDocumentCurrent = useCallback(
    (source: string) => runtimeDocument?.html === source && runtimeDocument.request === htmlRequest.current,
    [runtimeDocument],
  )

  return { ...runtime, html, composed, shownHtml, runtimeDocument, isDocumentCurrent }
}
