import Foundation
import DoopCore

enum CanvasSocketChecks {
    static func run() throws {
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let task = CanvasSocket.task(session: session, request: URLRequest(url: URL(string: "wss://doop.design/ws")!))
        defer { task.cancel(with: .goingAway, reason: nil) }
        // A canvas can contain many megabytes of HTML. Check the actual socket
        // factory and decode an init larger than the old limit without dialing.
        let html = "<p>" + String(repeating: "x", count: 2 * 1024 * 1024) + "</p>"
        let data = try JSONSerialization.data(withJSONObject: [
            "type": "init", "canvas": ["id": "c", "name": "Large canvas", "frames": [
                ["id": "f", "canvasId": "c", "name": "Frame", "x": 0, "y": 0, "width": 390, "height": 844, "html": html]
            ]], "presences": [], "tasks": [], "comments": []
        ])
        precondition(data.count > 1024 * 1024 && data.count < task.maximumMessageSize)
        let event = try JSONDecoder().decode(CanvasEvent.self, from: data)
        precondition(event.canvas?.frames.first?.html == html)

        let raw = Data(#"{"id":"f&1","canvasId":"c","name":"A","x":0,"y":0,"width":40,"height":50,"updatedAt":2,"rendered":1}"#.utf8)
        var meta = try JSONDecoder().decode(DesignFrame.self, from: raw)
        precondition(!meta.hasPreview)
        precondition(FrameViewPage.path(canvas: "c", ids: [meta.id, "+"]).hasSuffix("frameId=f%261&frameId=%2B"))
        func page(_ stamp: Int, _ rendered: Int) -> Data {
            Data("""
            {"version":1,"views":[{"frameId":"f&1","kind":"composed","updatedAt":\(stamp),"rendered":\(rendered),"html":""}]}
            """.utf8)
        }
        let reordered = try? FrameViewPage.decode(page(2, 1), requested: ["other", meta.id])
        precondition(reordered == nil)
        for (stamp, rendered) in [(1, 1), (2, 0), (2, 1)] {
            let view = try FrameViewPage.decode(page(stamp, rendered), requested: [meta.id, "other"])[0]
            let accepted = meta.accept(view)
            precondition(accepted == (stamp == 2 && rendered == 1))
        }
        precondition(meta.editableDocument && meta.html.isEmpty)
        var board = event.canvas!
        board.frames.append(meta)
        _ = board.trimViews([meta.id, "f"], limit: 8)
        precondition(!board.frames[0].hasPreview && board.frames[1].editableDocument)

        let lost = URLError(.networkConnectionLost)
        precondition(CanvasSocket.failure(for: lost, closeCode: 0).shouldRetry)
        precondition(CanvasSocket.failure(for: URLError(.notConnectedToInternet), closeCode: 0) == .interrupted)
        precondition(CanvasSocket.failure(for: lost, closeCode: 4401) == .sessionExpired)
        precondition(CanvasSocket.failure(for: lost, closeCode: 4403) == .accessDenied)
        precondition(CanvasSocket.failure(for: lost, closeCode: 4404) == .notFound)
        precondition(CanvasSocket.failure(for: lost, closeCode: 1009) == .messageTooLarge)
        // A collaborator can replace an artboard with standalone artwork and back.
        var frame = event.canvas!.frames[0]
        frame.html = #"<body style="margin:0" data-doop-canvas-element="true"><img></body>"#
        precondition(frame.isCanvasElement)
        frame.html = #"<BODY DATA-DOOP-CANVAS-ELEMENT="true"><svg></svg></BODY>"#
        precondition(frame.isCanvasElement)
        frame.html = #"<body><div data-doop-canvas-element="true"></div></body>"#
        precondition(!frame.isCanvasElement)

        let oversized = NSError(domain: NSPOSIXErrorDomain, code: Int(POSIXErrorCode.EMSGSIZE.rawValue))
        precondition(CanvasSocket.failure(for: oversized, closeCode: 0) == .messageTooLarge)
        let malformed = DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "fixture"))
        precondition(CanvasSocket.failure(for: malformed, closeCode: 0) == .invalidData)
        for failure: CanvasSocket.Failure in [.sessionExpired, .accessDenied, .notFound, .messageTooLarge, .invalidData] {
            precondition(!failure.shouldRetry, "Permanent failures must not enter a reconnect loop")
            precondition(!failure.message.contains("Reconnecting"))
        }
        print("Canvas socket checks passed.")
    }
}
