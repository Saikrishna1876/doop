package design.doop.android

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class FrameViewsTest {
    private val frame = Frame("f","c","One",0f,0f,100f,100f,"", updatedAt=3000,rendered=4)
    private val view = obj("frameId" to "f","updatedAt" to 3000,"rendered" to 4,"kind" to "composed","html" to "<p>Hi</p>")

    @Test fun aMissingDocumentAndAnEmptyDesignAreDifferent() {
        val pending=frame.withoutView()
        assertFalse(pending.body().has("html"))
        assertTrue(frame.body().has("html"))
        assertEquals(pending,Frame.parse(pending.json()))
        assertEquals(frame,Frame.parse(frame.json()))
        assertTrue(runCatching { pending.requireDocument() }.isFailure)
        val fallback=pending.withView(view.put("kind","fallback"))
        assertTrue(fallback.hasPreview)
        assertFalse(fallback.body().has("html"))
        assertFalse(fallback.editableDocument)
        assertTrue(runCatching { fallback.requireDocument() }.isFailure)
    }

    @Test fun staleOrWrongViewsCannotOverwriteAFrame() {
        val pending=frame.withoutView()
        assertEquals(pending,pending.withView(view.put("updatedAt",2999)))
        assertEquals(pending,pending.withView(view.put("updatedAt",3000).put("rendered",3)))
        assertEquals(pending,pending.withView(view.put("rendered",4).put("frameId","another")))
        val fresh=pending.withView(view.put("frameId","f"))
        assertEquals("<p>Hi</p>",fresh.html)
        assertTrue(fresh.editableDocument)
        assertEquals(fresh,fresh.withView(view.put("html","<b>Old</b>")))
        assertEquals(FrameContent.Failed,pending.withView(view.put("kind","too-large")).content)
    }

    @Test fun preservesShortPagesAndRejectsWrongOrder() {
        val response=obj("version" to 1,"views" to JSONArray(listOf(view)))
        assertEquals(setOf("f"),readViews(response,listOf("f","later")).keys)
        assertTrue(runCatching { readViews(response,listOf("later","f")) }.isFailure)
        assertTrue(runCatching { readViews(response.put("views",JSONArray()),listOf("f")) }.isFailure)
        assertTrue(viewPath("c",listOf("a&b")).endsWith("frameId=a%26b"))
    }

    @Test fun selectionAndViewportTakePriorityAndOffscreenDocumentsAreDropped() {
        val frames=(0..1999).map { frame.copy(id="f$it",x=it*110f,html="Document $it") }
        val focus=viewPriority(frames,"f1999",Viewport("p",0f,0f,180f,100f))
        assertEquals(listOf("f1999","f0","f1","f2"),focus)
        val window=viewWindow(frames,focus)
        assertEquals(focus.toSet(),window.frames.filter { it.editableDocument }.map { it.id }.toSet())
        assertEquals(48,viewPriority(frames,null,Viewport("p",0f,0f,300000f,100f)).size)
        val budget=viewWindow(window.frames,focus,13)
        assertEquals(listOf("f1999"),budget.frames.filter { it.editableDocument }.map { it.id })
        assertTrue(budget.pending.isEmpty())
        assertFalse(budget.frames.first().body().has("html"))
    }
}
