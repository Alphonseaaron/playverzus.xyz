import CommonCrypto
import CoreImage
import Flutter
import ReplayKit
import UIKit
import UserNotifications

@main
@objc class AppDelegate: FlutterAppDelegate {
    private let channelName = "xyz.playverzus.v2/device_bridge"
    private let appGroupId = "group.xyz.playverzus.v2"
    private let broadcastExtensionBundleId = "xyz.playverzus.playverzusV2.PlayverzusBroadcastUpload"
    private let frameFileName = "pvz_latest_frame.jpg"
    private let broadcastActiveKey = "pvz_broadcast_active"
    private let frameTimestampKey = "pvz_latest_frame_ts"

    private var captureWaitTimer: Timer?
    private var captureObserver: NSObjectProtocol?
    private var pendingCaptureResult: FlutterResult?
    private var activePickerView: RPSystemBroadcastPickerView?

    override func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        GeneratedPluginRegistrant.register(with: self)

        if let controller = window?.rootViewController as? FlutterViewController {
            let channel = FlutterMethodChannel(
                name: channelName,
                binaryMessenger: controller.binaryMessenger
            )
            channel.setMethodCallHandler { [weak self] call, result in
                self?.handleMethodCall(call, result: result)
            }
        }

        return super.application(application, didFinishLaunchingWithOptions: launchOptions)
    }

    private func handleMethodCall(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        switch call.method {
        case "getDeviceFingerprint":
            let vendorId = UIDevice.current.identifierForVendor?.uuidString ?? "unknown-ios-vendor"
            let model = UIDevice.current.model
            let sysVer = UIDevice.current.systemVersion
            let raw = "\(vendorId)|Apple|\(model)|\(sysVer)"
            let hash = String(sha256Hex(raw).prefix(16)).uppercased()
            result([
                "fingerprint": "PVZ-IOS-\(hash)",
                "deviceModel": "Apple \(model)",
                "osVersion": "iOS \(sysVer)",
                "hardwareAttested": true,
            ])

        case "getNotificationPermissionState":
            UNUserNotificationCenter.current().getNotificationSettings { settings in
                DispatchQueue.main.async {
                    switch settings.authorizationStatus {
                    case .authorized, .provisional, .ephemeral:
                        result("granted")
                    case .denied:
                        result("denied")
                    default:
                        result("default")
                    }
                }
            }

        case "requestNotificationPermission":
            UNUserNotificationCenter.current().requestAuthorization(
                options: [.alert, .badge, .sound]
            ) { granted, _ in
                DispatchQueue.main.async {
                    result(granted)
                }
            }

        case "sendMatchNotification":
            let args = call.arguments as? [String: Any]
            let title = (args?["title"] as? String) ?? "playverzus.xyz Match Update"
            let body = (args?["body"] as? String) ?? ""
            let ongoing = (args?["ongoing"] as? Bool) ?? false

            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = ongoing ? nil : .default

            let identifier = ongoing
                ? "playverzus_live_match"
                : "playverzus_event_\(Int(Date().timeIntervalSince1970 * 1000))"
            let req = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
            UNUserNotificationCenter.current().add(req) { error in
                DispatchQueue.main.async {
                    result(error == nil)
                }
            }

        case "requestCapturePermission":
            requestReplayKitBroadcastPermission(result: result)

        case "startNativeCapture":
            let args = call.arguments as? [String: Any]
            let gameTitle = (args?["gameTitle"] as? String) ?? "Live Match"
            let roomCode = (args?["roomCode"] as? String) ?? "LIVE"
            let matchId = (args?["matchId"] as? String) ?? "live_match"

            UserDefaults(suiteName: appGroupId)?.set(matchId, forKey: "pvz_live_match_id")

            let content = UNMutableNotificationContent()
            content.title = "playverzus.xyz Live · \(gameTitle) (\(roomCode))"
            content.body = isReplayKitBroadcastActive()
                ? "ReplayKit live capture armed. Play normally — winner & payout sync automatically."
                : "Match active in background. Enable Screen Broadcast when ready for automatic capture."
            let req = UNNotificationRequest(
                identifier: "playverzus_live_match",
                content: content,
                trigger: nil
            )
            UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
            result(true)

        case "getLatestCapturedFrame":
            result(readLatestAppGroupFrameBase64())

        case "stopNativeCapture":
            clearCaptureArtifacts()
            result(nil)

        case "scanInstalledGames":
            let args = call.arguments as? [String: Any]
            let targets = (args?["targets"] as? [String: String]) ?? [:]
            DispatchQueue.main.async {
                var installed: [String] = []
                for (gameId, target) in targets {
                    guard !target.hasPrefix("http"),
                          let url = URL(string: target),
                          UIApplication.shared.canOpenURL(url) else {
                        continue
                    }
                    installed.append(gameId)
                }
                result(installed)
            }

        case "scanInstalledAppsDetailed":
            let args = call.arguments as? [String: Any]
            let targets = (args?["targets"] as? [String: String]) ?? [:]
            DispatchQueue.main.async {
                var seen = Set<String>()
                var items: [[String: String]] = []
                let schemeLabels: [String: (String, String?)] = [
                    "com.epicgames.fortnite": ("Fortnite", "fortnite"),
                    "chess": ("Chess.com", "chess"),
                    "efootball": ("eFootball Mobile", "efootballm"),
                    "pubgmobile": ("PUBG Mobile", "pubgm"),
                    "mobilelegends": ("Mobile Legends: Bang Bang", "mlbb"),
                    "subwaysurf": ("Subway Surfers", "subway"),
                    "eightballpool": ("8 Ball Pool", "8ballpool"),
                    "steam": ("Steam", nil),
                    "riotclient": ("Riot Mobile / Client", "val"),
                    "roblox": ("Roblox", nil),
                ]
                for (gameId, target) in targets {
                    guard !target.hasPrefix("http"),
                          let url = URL(string: target),
                          UIApplication.shared.canOpenURL(url) else {
                        continue
                    }
                    let schemeKey = (url.scheme ?? target).lowercased()
                    if seen.insert(schemeKey).inserted {
                        let meta = schemeLabels[schemeKey]
                        items.append([
                            "name": meta?.0 ?? gameId.uppercased(),
                            "identifier": target,
                            "source": "iPhone / iPad App",
                            "matchedGameId": gameId,
                        ])
                    }
                }
                for (scheme, meta) in schemeLabels {
                    guard seen.insert(scheme).inserted,
                          let url = URL(string: "\(scheme)://"),
                          UIApplication.shared.canOpenURL(url) else {
                        continue
                    }
                    var item: [String: String] = [
                        "name": meta.0,
                        "identifier": "\(scheme)://",
                        "source": "iPhone / iPad App",
                    ]
                    if let gid = meta.1 {
                        item["matchedGameId"] = gid
                    }
                    items.append(item)
                }
                result(items)
            }

        case "launchGame":
            let args = call.arguments as? [String: Any]
            let launchUri = args?["launchUri"] as? String
            guard let raw = launchUri, !raw.isEmpty, let url = URL(string: raw) else {
                result(false)
                return
            }
            DispatchQueue.main.async {
                UIApplication.shared.open(url, options: [:]) { opened in
                    result(opened)
                }
            }

        default:
            result(FlutterMethodNotImplemented)
        }
    }

    private func isReplayKitBroadcastActive() -> Bool {
        if UIScreen.main.isCaptured {
            return true
        }
        return UserDefaults(suiteName: appGroupId)?.bool(forKey: broadcastActiveKey) == true
    }

    private func requestReplayKitBroadcastPermission(result: @escaping FlutterResult) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                result(false)
                return
            }
            if self.isReplayKitBroadcastActive() {
                result(true)
                return
            }

            guard let hostView = self.window?.rootViewController?.view else {
                result(false)
                return
            }

            self.finishPendingCaptureRequest(with: false)
            self.pendingCaptureResult = result

            let picker = RPSystemBroadcastPickerView(frame: CGRect(x: -120, y: -120, width: 64, height: 64))
            picker.preferredExtension = self.broadcastExtensionBundleId
            picker.showsMicrophoneButton = false
            hostView.addSubview(picker)
            self.activePickerView = picker

            for subview in picker.subviews {
                if let btn = subview as? UIButton {
                    btn.sendActions(for: .touchUpInside)
                    break
                }
            }

            self.captureObserver = NotificationCenter.default.addObserver(
                forName: UIScreen.capturedDidChangeNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                guard let self = self else { return }
                if self.isReplayKitBroadcastActive() {
                    self.finishPendingCaptureRequest(with: true)
                }
            }

            var elapsed = 0.0
            self.captureWaitTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] t in
                guard let self = self else {
                    t.invalidate()
                    return
                }
                elapsed += 0.5
                if self.isReplayKitBroadcastActive() {
                    self.finishPendingCaptureRequest(with: true)
                } else if elapsed >= 25.0 {
                    self.finishPendingCaptureRequest(with: false)
                }
            }
        }
    }

    private func finishPendingCaptureRequest(with granted: Bool) {
        captureWaitTimer?.invalidate()
        captureWaitTimer = nil
        if let observer = captureObserver {
            NotificationCenter.default.removeObserver(observer)
            captureObserver = nil
        }
        activePickerView?.removeFromSuperview()
        activePickerView = nil
        if let res = pendingCaptureResult {
            pendingCaptureResult = nil
            res(granted)
        }
    }

    private func readLatestAppGroupFrameBase64() -> String? {
        let defaults = UserDefaults(suiteName: appGroupId)
        let lastTs = defaults?.double(forKey: frameTimestampKey) ?? 0
        if lastTs > 0 && Date().timeIntervalSince1970 - lastTs > 30.0 {
            return nil
        }
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroupId
        ) else {
            return nil
        }
        let frameUrl = container.appendingPathComponent(frameFileName)
        guard let data = try? Data(contentsOf: frameUrl), !data.isEmpty else {
            return nil
        }
        return data.base64EncodedString()
    }

    private func clearCaptureArtifacts() {
        finishPendingCaptureRequest(with: false)
        let defaults = UserDefaults(suiteName: appGroupId)
        defaults?.removeObject(forKey: "pvz_live_match_id")
        defaults?.removeObject(forKey: frameTimestampKey)
        if let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroupId
        ) {
            try? FileManager.default.removeItem(at: container.appendingPathComponent(frameFileName))
        }
        UNUserNotificationCenter.current().removeDeliveredNotifications(
            withIdentifiers: ["playverzus_live_match"]
        )
    }

    private func sha256Hex(_ input: String) -> String {
        let data = Data(input.utf8)
        var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
        data.withUnsafeBytes { bytes in
            _ = CC_SHA256(bytes.baseAddress, CC_LONG(data.count), &digest)
        }
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}
