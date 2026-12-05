import CoreImage
import Foundation
import ImageIO
import ReplayKit
import UIKit

/// ReplayKit Broadcast Upload Extension for Playverzus iOS.
/// Throttles system-wide game screen frames every ~4s and writes compressed JPEGs
/// into the App Group container (`group.xyz.playverzus.v2`) under iOS's 50 MB extension budget.
class SampleHandler: RPBroadcastSampleHandler {
    private let appGroupId = "group.xyz.playverzus.v2"
    private let frameFileName = "pvz_latest_frame.jpg"
    private let broadcastActiveKey = "pvz_broadcast_active"
    private let frameTimestampKey = "pvz_latest_frame_ts"

    private lazy var ciContext = CIContext(options: [
        .cacheIntermediates: false,
        .useSoftwareRenderer: false,
    ])
    private var lastEncodedAt: TimeInterval = 0

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        let defaults = UserDefaults(suiteName: appGroupId)
        defaults?.set(true, forKey: broadcastActiveKey)
        defaults?.synchronize()
    }

    override func broadcastPaused() {
        UserDefaults(suiteName: appGroupId)?.set(false, forKey: broadcastActiveKey)
    }

    override func broadcastResumed() {
        UserDefaults(suiteName: appGroupId)?.set(true, forKey: broadcastActiveKey)
    }

    override func broadcastFinished() {
        let defaults = UserDefaults(suiteName: appGroupId)
        defaults?.set(false, forKey: broadcastActiveKey)
        defaults?.removeObject(forKey: frameTimestampKey)
        if let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) {
            try? FileManager.default.removeItem(at: container.appendingPathComponent(frameFileName))
        }
    }

    override func processSampleBuffer(
        _ sampleBuffer: CMSampleBuffer,
        with sampleBufferType: RPSampleBufferType
    ) {
        guard sampleBufferType == .video else { return }

        let now = Date().timeIntervalSince1970
        if now - lastEncodedAt < 4.0 {
            return
        }
        lastEncodedAt = now

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroupId
        ) else { return }

        autoreleasepool {
            var ciImage = CIImage(cvPixelBuffer: pixelBuffer)

            if let orientationVal = CMGetAttachment(
                sampleBuffer,
                key: RPVideoSampleOrientationKey as CFString,
                attachmentModeOut: nil
            ) as? NSNumber {
                let rawOrientation = Int32(orientationVal.uint32Value)
                if let cgOrientation = CGImagePropertyOrientation(rawValue: UInt32(rawOrientation)) {
                    ciImage = ciImage.oriented(cgOrientation)
                }
            }

            let extent = ciImage.extent
            let maxSide = max(extent.width, extent.height)
            if maxSide > 1280, maxSide > 0 {
                let scale = 1280.0 / maxSide
                ciImage = ciImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
            }

            guard let cgImage = ciContext.createCGImage(ciImage, from: ciImage.extent) else {
                return
            }
            let uiImage = UIImage(cgImage: cgImage)
            guard let jpegData = uiImage.jpegData(compressionQuality: 0.72) else {
                return
            }

            let targetUrl = container.appendingPathComponent(frameFileName)
            try? jpegData.write(to: targetUrl, options: .atomic)
            let defaults = UserDefaults(suiteName: appGroupId)
            defaults?.set(true, forKey: broadcastActiveKey)
            defaults?.set(now, forKey: frameTimestampKey)
        }
    }
}
