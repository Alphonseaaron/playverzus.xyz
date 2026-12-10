import Cocoa
import CommonCrypto
import CoreGraphics
import FlutterMacOS
import IOKit
import UserNotifications

#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
#endif

@main
class AppDelegate: FlutterAppDelegate {
  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    return true
  }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
    return true
  }
}

final class MacDeviceBridge {
  static let shared = MacDeviceBridge()
  private let channelName = "xyz.playverzus.v2/device_bridge"

  private let lock = NSLock()
  private let captureQueue = DispatchQueue(label: "xyz.playverzus.v2.mac_capture", qos: .utility)
  private var captureTimer: DispatchSourceTimer?
  private var latestFrameBase64: String?
  private var captureActive = false

  private init() {}

  func register(with messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: channelName, binaryMessenger: messenger)
    channel.setMethodCallHandler { [weak self] call, result in
      self?.handleMethodCall(call, result: result)
    }
  }

  private func handleMethodCall(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "getDeviceFingerprint":
      let platformUuid = readPlatformUUID() ?? Host.current().localizedName ?? "unknown-mac"
      let osVer = ProcessInfo.processInfo.operatingSystemVersionString
      let raw = "\(platformUuid)|Apple|Mac|\(osVer)"
      let hash = String(sha256Hex(raw).prefix(16)).uppercased()
      result([
        "fingerprint": "PVZ-MAC-\(hash)",
        "deviceModel": "Apple Mac",
        "osVersion": "macOS \(osVer)",
        "hardwareAttested": true,
      ])

    case "getNotificationPermissionState":
      guard Bundle.main.bundleIdentifier != nil else {
        result("default")
        return
      }
      UNUserNotificationCenter.current().getNotificationSettings { settings in
        DispatchQueue.main.async {
          switch settings.authorizationStatus {
          case .authorized, .provisional:
            result("granted")
          case .denied:
            result("denied")
          default:
            result("default")
          }
        }
      }

    case "requestNotificationPermission":
      guard Bundle.main.bundleIdentifier != nil else {
        result(false)
        return
      }
      UNUserNotificationCenter.current().requestAuthorization(
        options: [.alert, .badge, .sound]
      ) { granted, _ in
        DispatchQueue.main.async {
          result(granted)
        }
      }

    case "sendMatchNotification":
      guard Bundle.main.bundleIdentifier != nil else {
        result(false)
        return
      }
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
      if #available(macOS 10.15, *) {
        if CGPreflightScreenCaptureAccess() {
          result(true)
        } else {
          let granted = CGRequestScreenCaptureAccess()
          result(granted || CGPreflightScreenCaptureAccess())
        }
      } else {
        result(true)
      }

    case "startNativeCapture":
      let args = call.arguments as? [String: Any]
      let gameTitle = (args?["gameTitle"] as? String) ?? "Live Match"
      let roomCode = (args?["roomCode"] as? String) ?? "LIVE"
      startCaptureLoop()

      if Bundle.main.bundleIdentifier != nil {
        let content = UNMutableNotificationContent()
        content.title = "playverzus.xyz Live · \(gameTitle) (\(roomCode))"
        content.body = "macOS background scoreboard capture active. Payouts verify automatically."
        let req = UNNotificationRequest(identifier: "playverzus_live_match", content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
      }
      result(true)

    case "getLatestCapturedFrame":
      lock.lock()
      let frame = latestFrameBase64
      lock.unlock()
      result(frame)

    case "stopNativeCapture":
      stopCaptureLoop()
      if Bundle.main.bundleIdentifier != nil {
        UNUserNotificationCenter.current().removeDeliveredNotifications(
          withIdentifiers: ["playverzus_live_match"]
        )
      }
      result(nil)

    case "scanInstalledGames":
      let args = call.arguments as? [String: Any]
      let targets = (args?["targets"] as? [String: String]) ?? [:]
      captureQueue.async {
        let installed = self.detectInstalledGames(targets: targets)
        DispatchQueue.main.async {
          result(installed)
        }
      }

    case "scanInstalledAppsDetailed":
      captureQueue.async {
        let items = self.detectInstalledAppsDetailed()
        DispatchQueue.main.async {
          result(items)
        }
      }

    case "launchGame":
      let args = call.arguments as? [String: Any]
      let launchUri = args?["launchUri"] as? String
      if let raw = launchUri, !raw.isEmpty, let url = URL(string: raw) {
        DispatchQueue.main.async {
          result(NSWorkspace.shared.open(url))
        }
        return
      }
      result(false)

    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func startCaptureLoop() {
    stopCaptureLoop()
    lock.lock()
    captureActive = true
    lock.unlock()

    let timer = DispatchSource.makeTimerSource(queue: captureQueue)
    timer.schedule(deadline: .now() + 1.0, repeating: 4.0)
    timer.setEventHandler { [weak self] in
      self?.captureTick()
    }
    captureTimer = timer
    timer.resume()
  }

  private func stopCaptureLoop() {
    captureTimer?.cancel()
    captureTimer = nil
    lock.lock()
    captureActive = false
    latestFrameBase64 = nil
    lock.unlock()
  }

  private func captureTick() {
    lock.lock()
    let active = captureActive
    lock.unlock()
    guard active else { return }

    if #available(macOS 10.15, *), !CGPreflightScreenCaptureAccess() {
      return
    }

    #if canImport(ScreenCaptureKit)
    if #available(macOS 14.0, *) {
      SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { [weak self] content, _ in
        guard let self = self, let display = content?.displays.first else {
          self?.fallbackCgDisplayCapture()
          return
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        let maxW = 1280
        let scale = display.width > maxW ? Double(maxW) / Double(display.width) : 1.0
        config.width = max(320, Int(Double(display.width) * scale))
        config.height = max(240, Int(Double(display.height) * scale))
        config.showsCursor = false

        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { [weak self] image, _ in
          if let image = image {
            self?.storeEncodedCgImage(image)
          } else {
            self?.fallbackCgDisplayCapture()
          }
        }
      }
      return
    }
    #endif

    fallbackCgDisplayCapture()
  }

  private func fallbackCgDisplayCapture() {
    guard let image = CGDisplayCreateImage(CGMainDisplayID()) else { return }
    storeEncodedCgImage(image)
  }

  private func storeEncodedCgImage(_ image: CGImage) {
    let origW = image.width
    let origH = image.height
    guard origW > 32, origH > 32 else { return }

    var targetW = origW
    var targetH = origH
    if targetW > 1280 {
      targetH = max(32, (origH * 1280) / targetW)
      targetW = 1280
    }

    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
      data: nil,
      width: targetW,
      height: targetH,
      bitsPerComponent: 8,
      bytesPerRow: 0,
      space: colorSpace,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return }

    ctx.interpolationQuality = .medium
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: targetW, height: targetH))
    guard let resized = ctx.makeImage() else { return }

    let rep = NSBitmapImageRep(cgImage: resized)
    guard let jpeg = rep.representation(
      using: .jpeg,
      properties: [.compressionFactor: NSNumber(value: 0.78)]
    ) else { return }

    let b64 = jpeg.base64EncodedString()
    lock.lock()
    if captureActive {
      latestFrameBase64 = b64
    }
    lock.unlock()
  }

  private func detectInstalledGames(targets: [String: String]) -> [String] {
    let fm = FileManager.default
    var installedNames = Set<String>()

    let appDirs = [
      "/Applications",
      fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path,
      fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Home").path,
    ]
    for dir in appDirs {
      if let items = try? fm.contentsOfDirectory(atPath: dir) {
        for item in items {
          installedNames.insert(item.lowercased())
        }
      }
    }

    let steamCommon = fm.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/Application Support/Steam/steamapps/common")
      .path
    if let steamGames = try? fm.contentsOfDirectory(atPath: steamCommon) {
      for g in steamGames {
        installedNames.insert(g.lowercased())
      }
    }

    let keywordMap: [String: [String]] = [
      "cs2": ["counter-strike global offensive", "counter-strike 2"],
      "dota2": ["dota 2", "dota 2 beta"],
      "lol": ["league of legends.app"],
      "val": ["valorant", "riot client.app"],
      "rl": ["rocket league"],
      "apex": ["apex legends"],
      "fortnite": ["fortnite"],
      "roblox": ["roblox.app"],
    ]

    let bundleIds: [String: [String]] = [
      "cs2": ["com.valvesoftware.steam"],
      "dota2": ["com.valvesoftware.steam"],
      "lol": ["com.riotgames.LeagueofLegends.GameClient", "com.riotgames.RiotGames.RiotClient"],
      "val": ["com.riotgames.RiotGames.RiotClient"],
      "roblox": ["com.roblox.RobloxPlayer"],
    ]

    var found: [String] = []
    for (gameId, procName) in targets {
      let procStem = procName.replacingOccurrences(of: ".exe", with: "").lowercased()
      let checks = (keywordMap[gameId] ?? []) + [procStem]
      let matchedDir = checks.contains(where: { needle in
        !needle.isEmpty && installedNames.contains(where: { $0.contains(needle) })
      })
      let matchedBundle = (bundleIds[gameId] ?? []).contains(where: { bid in
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: bid) != nil
      })
      if matchedDir || matchedBundle {
        found.append(gameId)
      }
    }
    return found
  }

  private func detectInstalledAppsDetailed() -> [[String: String]] {
    let fm = FileManager.default
    var seen = Set<String>()
    var items: [[String: String]] = []

    func pushItem(_ rawName: String, source: String, identifier: String = "") {
      let clean = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
      let lower = clean.lowercased()
      guard !clean.isEmpty,
            !lower.hasPrefix("."),
            lower != "steamworks shared",
            lower != "steam controller configs",
            seen.insert("\(lower)|\(source)").inserted else {
        return
      }
      items.append([
        "name": clean,
        "source": source,
        "identifier": identifier.isEmpty ? clean : identifier,
      ])
    }

    let steamAppsDir = fm.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/Application Support/Steam/steamapps")
    if let acfs = try? fm.contentsOfDirectory(atPath: steamAppsDir.path) {
      for f in acfs where f.hasPrefix("appmanifest_") && f.hasSuffix(".acf") {
        let full = steamAppsDir.appendingPathComponent(f).path
        if let txt = try? String(contentsOfFile: full, encoding: .utf8),
           let name = extractAcfField(txt, key: "name") {
          pushItem(name, source: "Steam", identifier: f)
        }
      }
    }
    let steamCommon = steamAppsDir.appendingPathComponent("common").path
    if let steamDirs = try? fm.contentsOfDirectory(atPath: steamCommon) {
      for dir in steamDirs {
        pushItem(dir, source: "Steam")
      }
    }

    let appDirs = [
      "/Applications",
      fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path,
    ]
    for dir in appDirs {
      if let entries = try? fm.contentsOfDirectory(atPath: dir) {
        for entry in entries where entry.hasSuffix(".app") {
          let stripped = String(entry.dropLast(4))
          let lower = stripped.lowercased()
          // Include games & game launchers while keeping OS clutter out
          let knownGameKeywords = [
            "steam", "epic", "riot", "league", "valorant", "counter-strike",
            "dota", "rocket", "fortnite", "apex", "roblox", "chess", "minecraft",
            "battle.net", "ea app", "origin", "ea sports", "efootball", "tekken",
            "mortal kombat", "pubg", "call of duty", "marvel", "8 ball", "subway",
            "game", "play"
          ]
          if knownGameKeywords.contains(where: { lower.contains($0) }) {
            pushItem(stripped, source: "macOS Applications")
          }
        }
      }
    }

    let bundleNames: [(String, String)] = [
      ("com.riotgames.LeagueofLegends.GameClient", "League of Legends"),
      ("com.riotgames.RiotGames.RiotClient", "Riot Client"),
      ("com.valvesoftware.steam", "Steam"),
      ("com.roblox.RobloxPlayer", "Roblox"),
    ]
    for (bid, title) in bundleNames {
      if NSWorkspace.shared.urlForApplication(withBundleIdentifier: bid) != nil {
        pushItem(title, source: "macOS Bundle", identifier: bid)
      }
    }
    return items
  }

  private func extractAcfField(_ text: String, key: String) -> String? {
    for line in text.components(separatedBy: .newlines) {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if trimmed.lowercased().hasPrefix("\"\(key.lowercased())\"") {
        let parts = trimmed.components(separatedBy: "\"")
        if parts.count >= 4 {
          return parts[3]
        }
      }
    }
    return nil
  }

  private func readPlatformUUID() -> String? {
    let matching = IOServiceMatching("IOPlatformExpertDevice")
    let service = IOServiceGetMatchingService(mach_port_t(0), matching)
    guard service != 0 else { return nil }
    defer { IOObjectRelease(service) }
    guard let raw = IORegistryEntryCreateCFProperty(
      service,
      kIOPlatformUUIDKey as CFString,
      kCFAllocatorDefault,
      0
    )?.takeRetainedValue() as? String else {
      return nil
    }
    return raw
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
