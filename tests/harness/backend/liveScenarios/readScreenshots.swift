// Normalized line centers are measured from the top left on both platforms.
import Foundation
import Vision

struct Line: Encodable {
    let text: String
    let x: CGFloat
    let y: CGFloat
}

let screens = try CommandLine.arguments.dropFirst().map { path in
    try autoreleasepool {
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(url: URL(fileURLWithPath: path)).perform([request])
        return (request.results ?? []).compactMap { row -> Line? in
            guard let text = row.topCandidates(1).first?.string else { return nil }
            return Line(text: text, x: row.boundingBox.midX, y: 1 - row.boundingBox.midY)
        }
    }
}
FileHandle.standardOutput.write(try JSONEncoder().encode(screens))
