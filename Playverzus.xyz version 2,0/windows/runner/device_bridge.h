#ifndef RUNNER_DEVICE_BRIDGE_H_
#define RUNNER_DEVICE_BRIDGE_H_

#include <windows.h>

#include <flutter/binary_messenger.h>
#include <flutter/encodable_value.h>
#include <flutter/method_channel.h>

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

/// Native Win32/DXGI-GDI+ Device Bridge implementing `xyz.playverzus.v2/device_bridge`:
/// - Hardware-attested MachineGuid SHA-256 fingerprint (`PVZ-WIN-...`)
/// - Steam / Riot / Epic installed game scanning & protocol launching
/// - Throttled (~4s) physical-DPI screen capture to compressed JPEG Base64
/// - Native Windows system tray match notifications
class WinDeviceBridge {
 public:
  WinDeviceBridge(HWND hwnd, flutter::BinaryMessenger* messenger);
  ~WinDeviceBridge();

  WinDeviceBridge(const WinDeviceBridge&) = delete;
  WinDeviceBridge& operator=(const WinDeviceBridge&) = delete;

 private:
  void HandleMethodCall(
      const flutter::MethodCall<flutter::EncodableValue>& call,
      std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result);

  void StartCaptureLoop();
  void StopCaptureLoop();
  void CaptureScreenTick();
  void ShowTrayNotification(const std::wstring& title,
                            const std::wstring& body);

  HWND hwnd_;
  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>> channel_;
  ULONG_PTR gdiplus_token_ = 0;

  std::atomic<bool> capturing_{false};
  std::atomic<bool> stop_requested_{false};
  std::thread capture_thread_;
  std::mutex frame_mutex_;
  std::string latest_frame_b64_;
  bool tray_icon_added_ = false;
};

#endif  // RUNNER_DEVICE_BRIDGE_H_
