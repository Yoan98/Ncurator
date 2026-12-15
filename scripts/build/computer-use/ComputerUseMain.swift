import AppKit
@preconcurrency import ApplicationServices
import CoreGraphics

// LaunchServices starts this mode from the verified standalone app. Asking
// from Electron or a child CLI can attach the grant to a different process.
@main enum ComputerUseMain {
    @MainActor static func main() {
        let args = CommandLine.arguments.dropFirst()
        guard args.first == "--request-macos-permissions" else {
            CuaNativeMain.main()
            return
        }
        NSApplication.shared.setActivationPolicy(.accessory)
        if args.contains("accessibility"), !AXIsProcessTrusted() {
            let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
        }
        if args.contains("screenRecording"), !CGPreflightScreenCaptureAccess() {
            _ = CGRequestScreenCaptureAccess()
        }
    }
}
