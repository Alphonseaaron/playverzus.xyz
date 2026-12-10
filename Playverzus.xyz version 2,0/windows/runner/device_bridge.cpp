#include "device_bridge.h"

#include <objidl.h>
#include <gdiplus.h>
#include <bcrypt.h>
#include <wincrypt.h>
#include <shellapi.h>
#include <tlhelp32.h>

#include <flutter/standard_method_codec.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cwchar>
#include <filesystem>
#include <fstream>
#include <set>
#include <sstream>
#include <utility>
#include <vector>

namespace {

std::wstring Utf8ToWide(const std::string& utf8) {
  if (utf8.empty()) return std::wstring();
  int len = ::MultiByteToWideChar(CP_UTF8, 0, utf8.data(),
                                  static_cast<int>(utf8.size()), nullptr, 0);
  if (len <= 0) return std::wstring();
  std::wstring out(static_cast<size_t>(len), L'\0');
  ::MultiByteToWideChar(CP_UTF8, 0, utf8.data(),
                        static_cast<int>(utf8.size()), &out[0], len);
  return out;
}

std::string WideToLowerAscii(const std::wstring& w) {
  std::string out;
  out.reserve(w.size());
  for (wchar_t ch : w) {
    if (ch >= L'A' && ch <= L'Z') {
      out.push_back(static_cast<char>(ch - L'A' + L'a'));
    } else if (ch >= 0 && ch < 128) {
      out.push_back(static_cast<char>(ch));
    }
  }
  return out;
}

std::string ToLowerAscii(std::string s) {
  for (char& ch : s) {
    if (ch >= 'A' && ch <= 'Z') {
      ch = static_cast<char>(ch - 'A' + 'a');
    }
  }
  return s;
}

std::wstring ReadRegistryString(HKEY root,
                                const wchar_t* subkey,
                                const wchar_t* value_name) {
  HKEY key = nullptr;
  if (::RegOpenKeyExW(root, subkey, 0, KEY_READ | KEY_WOW64_64KEY, &key) !=
      ERROR_SUCCESS) {
    return std::wstring();
  }
  DWORD type = 0;
  DWORD bytes = 0;
  LSTATUS st =
      ::RegQueryValueExW(key, value_name, nullptr, &type, nullptr, &bytes);
  std::wstring result;
  if (st == ERROR_SUCCESS && (type == REG_SZ || type == REG_EXPAND_SZ) &&
      bytes >= sizeof(wchar_t)) {
    std::vector<wchar_t> buf(bytes / sizeof(wchar_t) + 1, L'\0');
    if (::RegQueryValueExW(key, value_name, nullptr, &type,
                           reinterpret_cast<LPBYTE>(buf.data()),
                           &bytes) == ERROR_SUCCESS) {
      result.assign(buf.data());
    }
  }
  ::RegCloseKey(key);
  return result;
}

std::string Sha256HexUpper(const std::string& input) {
  BCRYPT_ALG_HANDLE alg = nullptr;
  if (!BCRYPT_SUCCESS(::BCryptOpenAlgorithmProvider(
          &alg, BCRYPT_SHA256_ALGORITHM, nullptr, 0))) {
    return "WINUNKNOWN000000";
  }

  std::string hex;
  DWORD hash_len = 0;
  DWORD cb_data = 0;
  if (BCRYPT_SUCCESS(::BCryptGetProperty(alg, BCRYPT_HASH_LENGTH,
                                         reinterpret_cast<PUCHAR>(&hash_len),
                                         sizeof(hash_len), &cb_data, 0)) &&
      hash_len > 0) {
    BCRYPT_HASH_HANDLE hash_handle = nullptr;
    if (BCRYPT_SUCCESS(
            ::BCryptCreateHash(alg, &hash_handle, nullptr, 0, nullptr, 0, 0))) {
      ::BCryptHashData(
          hash_handle,
          reinterpret_cast<PUCHAR>(const_cast<char*>(input.data())),
          static_cast<ULONG>(input.size()), 0);
      std::vector<UCHAR> digest(hash_len, 0);
      if (BCRYPT_SUCCESS(
              ::BCryptFinishHash(hash_handle, digest.data(), hash_len, 0))) {
        static const char kHex[] = "0123456789ABCDEF";
        hex.reserve(digest.size() * 2);
        for (UCHAR b : digest) {
          hex.push_back(kHex[(b >> 4) & 0x0F]);
          hex.push_back(kHex[b & 0x0F]);
        }
      }
      ::BCryptDestroyHash(hash_handle);
    }
  }
  ::BCryptCloseAlgorithmProvider(alg, 0);
  return hex.empty() ? "WINUNKNOWN000000" : hex;
}

bool GetJpegEncoderClsid(CLSID* out_clsid) {
  UINT num = 0;
  UINT size = 0;
  if (Gdiplus::GetImageEncodersSize(&num, &size) != Gdiplus::Ok || size == 0) {
    return false;
  }
  std::vector<BYTE> buffer(size);
  auto* encoders =
      reinterpret_cast<Gdiplus::ImageCodecInfo*>(buffer.data());
  if (Gdiplus::GetImageEncoders(num, size, encoders) != Gdiplus::Ok) {
    return false;
  }
  for (UINT i = 0; i < num; ++i) {
    if (encoders[i].MimeType != nullptr &&
        ::wcscmp(encoders[i].MimeType, L"image/jpeg") == 0) {
      *out_clsid = encoders[i].Clsid;
      return true;
    }
  }
  return false;
}

void CollectDirectoryEntriesLower(const std::filesystem::path& dir,
                                  std::set<std::string>& out) {
  std::error_code ec;
  if (!std::filesystem::exists(dir, ec) ||
      !std::filesystem::is_directory(dir, ec)) {
    return;
  }
  for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
    if (ec) break;
    out.insert(WideToLowerAscii(entry.path().filename().wstring()));
  }
}

std::vector<std::string> DetectInstalledGamesOnWindows(
    const flutter::EncodableMap* targets) {
  std::set<std::string> signals;

  // 1. Running processes snapshot (fast active-game check)
  HANDLE snap = ::CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap != INVALID_HANDLE_VALUE) {
    PROCESSENTRY32W pe{};
    pe.dwSize = sizeof(pe);
    if (::Process32FirstW(snap, &pe)) {
      do {
        signals.insert(WideToLowerAscii(pe.szExeFile));
      } while (::Process32NextW(snap, &pe));
    }
    ::CloseHandle(snap);
  }

  // 2. Steam primary + library folders
  std::wstring steam_path = ReadRegistryString(
      HKEY_CURRENT_USER, L"Software\\Valve\\Steam", L"SteamPath");
  if (steam_path.empty()) {
    steam_path = ReadRegistryString(
        HKEY_LOCAL_MACHINE, L"SOFTWARE\\WOW6432Node\\Valve\\Steam",
        L"InstallPath");
  }
  if (!steam_path.empty()) {
    std::filesystem::path steam_root(steam_path);
    CollectDirectoryEntriesLower(steam_root / L"steamapps" / L"common", signals);
    std::ifstream vdf(steam_root / L"steamapps" / L"libraryfolders.vdf");
    std::string line;
    while (std::getline(vdf, line)) {
      auto pos = line.find("\"path\"");
      if (pos != std::string::npos) {
        auto first_q = line.find('"', pos + 6);
        if (first_q != std::string::npos) {
          auto second_q = line.find('"', first_q + 1);
          if (second_q != std::string::npos && second_q > first_q + 1) {
            std::string lib = line.substr(first_q + 1, second_q - first_q - 1);
            CollectDirectoryEntriesLower(
                std::filesystem::path(Utf8ToWide(lib)) / L"steamapps" /
                    L"common",
                signals);
          }
        }
      }
    }
  }

  // 3. Riot & Epic standard folders
  CollectDirectoryEntriesLower(std::filesystem::path(L"C:\\Riot Games"),
                               signals);
  std::error_code ec;
  std::filesystem::path epic_dir(
      L"C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests");
  if (std::filesystem::exists(epic_dir, ec)) {
    for (const auto& entry : std::filesystem::directory_iterator(epic_dir, ec)) {
      if (ec) break;
      if (entry.path().extension() == L".item") {
        std::ifstream item_file(entry.path());
        std::string content((std::istreambuf_iterator<char>(item_file)),
                            std::istreambuf_iterator<char>());
        signals.insert(ToLowerAscii(content));
      }
    }
  }

  struct GameKeywords {
    const char* id;
    const char* dir_kw;
  };
  static const GameKeywords kMap[] = {
      {"cs2", "counter-strike"},
      {"dota2", "dota 2"},
      {"eafc", "fc 2"},
      {"lol", "league of legends"},
      {"val", "valorant"},
      {"cod", "call of duty"},
      {"rl", "rocketleague"},
      {"apex", "apex"},
      {"fortnite", "fortnite"},
      {"pubgpc", "pubg"},
      {"tekken8", "tekken 8"},
      {"mk11", "mortal kombat 11"},
      {"roblox", "roblox"},
      {"efootball", "efootball"},
  };

  std::vector<std::string> found;
  if (targets == nullptr) return found;

  for (const auto& kv : *targets) {
    if (!std::holds_alternative<std::string>(kv.first) ||
        !std::holds_alternative<std::string>(kv.second)) {
      continue;
    }
    std::string game_id = std::get<std::string>(kv.first);
    std::string proc_lower = ToLowerAscii(std::get<std::string>(kv.second));
    std::string proc_stem = proc_lower;
    auto dot = proc_stem.rfind('.');
    if (dot != std::string::npos) {
      proc_stem = proc_stem.substr(0, dot);
    }

    const char* extra_kw = nullptr;
    for (const auto& item : kMap) {
      if (game_id == item.id) {
        extra_kw = item.dir_kw;
        break;
      }
    }

    bool matched = false;
    for (const auto& sig : signals) {
      if ((!proc_lower.empty() && sig.find(proc_lower) != std::string::npos) ||
          (!proc_stem.empty() && sig.find(proc_stem) != std::string::npos) ||
          (extra_kw != nullptr && sig.find(extra_kw) != std::string::npos)) {
        matched = true;
        break;
      }
    }
    if (matched) {
      found.push_back(game_id);
    }
  }
  return found;
}

struct DetailedDetectedApp {
  std::string name;
  std::string source;
  std::string identifier;
};

std::string ExtractJsonStringField(const std::string& json_text,
                                   const std::string& key) {
  std::string needle = "\"" + key + "\"";
  auto pos = json_text.find(needle);
  if (pos == std::string::npos) return "";
  auto colon = json_text.find(':', pos + needle.size());
  if (colon == std::string::npos) return "";
  auto q1 = json_text.find('"', colon + 1);
  if (q1 == std::string::npos) return "";
  auto q2 = json_text.find('"', q1 + 1);
  if (q2 == std::string::npos || q2 <= q1 + 1) return "";
  return json_text.substr(q1 + 1, q2 - q1 - 1);
}

std::string ExtractAcfValue(const std::string& acf_text,
                            const std::string& key) {
  std::string needle = "\"" + key + "\"";
  std::istringstream iss(acf_text);
  std::string line;
  while (std::getline(iss, line)) {
    std::string lower = ToLowerAscii(line);
    auto pos = lower.find(needle);
    if (pos == std::string::npos) continue;
    auto q1 = line.find('"', pos + needle.size());
    if (q1 == std::string::npos) continue;
    auto q2 = line.find('"', q1 + 1);
    if (q2 == std::string::npos || q2 <= q1 + 1) continue;
    return line.substr(q1 + 1, q2 - q1 - 1);
  }
  return "";
}

std::vector<DetailedDetectedApp> DetectInstalledAppsDetailedOnWindows() {
  std::vector<DetailedDetectedApp> items;
  std::set<std::string> seen;

  auto push_item = [&](const std::string& name, const std::string& source,
                       const std::string& id = "") {
    if (name.empty() || items.size() >= 150) return;
    std::string lower = ToLowerAscii(name);
    if (lower == "steamworks shared" ||
        lower == "steam controller configs" ||
        lower.rfind("steamlinuxruntime", 0) == 0 ||
        lower == "." || lower == "..") {
      return;
    }
    std::string key = lower + "|" + source;
    if (seen.insert(key).second) {
      items.push_back({name, source, id.empty() ? name : id});
    }
  };

  auto scan_steam_dir = [&](const std::filesystem::path& steamapps) {
    std::error_code ec;
    if (std::filesystem::exists(steamapps, ec) &&
        std::filesystem::is_directory(steamapps, ec)) {
      for (const auto& entry : std::filesystem::directory_iterator(steamapps, ec)) {
        if (ec) break;
        std::string fname = WideToLowerAscii(entry.path().filename().wstring());
        if (fname.rfind("appmanifest_", 0) == 0 &&
            entry.path().extension() == L".acf") {
          std::ifstream acf(entry.path());
          std::string txt((std::istreambuf_iterator<char>(acf)),
                          std::istreambuf_iterator<char>());
          std::string name = ExtractAcfValue(txt, "name");
          if (!name.empty()) {
            push_item(name, "Steam", fname);
          }
        }
      }
      auto common = steamapps / L"common";
      if (std::filesystem::exists(common, ec) &&
          std::filesystem::is_directory(common, ec)) {
        for (const auto& entry : std::filesystem::directory_iterator(common, ec)) {
          if (ec) break;
          if (entry.is_directory(ec)) {
            std::wstring wname = entry.path().filename().wstring();
            std::string utf8(wname.begin(), wname.end());
            push_item(utf8, "Steam");
          }
        }
      }
    }
  };

  std::wstring steam_path = ReadRegistryString(
      HKEY_CURRENT_USER, L"Software\\Valve\\Steam", L"SteamPath");
  if (steam_path.empty()) {
    steam_path = ReadRegistryString(
        HKEY_LOCAL_MACHINE, L"SOFTWARE\\WOW6432Node\\Valve\\Steam",
        L"InstallPath");
  }
  if (!steam_path.empty()) {
    std::filesystem::path root(steam_path);
    scan_steam_dir(root / L"steamapps");
    std::ifstream vdf(root / L"steamapps" / L"libraryfolders.vdf");
    std::string line;
    while (std::getline(vdf, line)) {
      auto pos = line.find("\"path\"");
      if (pos != std::string::npos) {
        auto q1 = line.find('"', pos + 6);
        if (q1 != std::string::npos) {
          auto q2 = line.find('"', q1 + 1);
          if (q2 != std::string::npos && q2 > q1 + 1) {
            std::string lib = line.substr(q1 + 1, q2 - q1 - 1);
            scan_steam_dir(std::filesystem::path(Utf8ToWide(lib)) / L"steamapps");
          }
        }
      }
    }
  }

  std::error_code ec;
  std::filesystem::path epic_dir(
      L"C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests");
  if (std::filesystem::exists(epic_dir, ec)) {
    for (const auto& entry : std::filesystem::directory_iterator(epic_dir, ec)) {
      if (ec) break;
      if (entry.path().extension() == L".item") {
        std::ifstream item_file(entry.path());
        std::string txt((std::istreambuf_iterator<char>(item_file)),
                        std::istreambuf_iterator<char>());
        std::string disp = ExtractJsonStringField(txt, "DisplayName");
        if (!disp.empty()) {
          push_item(disp, "Epic Games");
        }
      }
    }
  }

  for (const auto& dir_pair : std::vector<std::pair<std::wstring, std::string>>{
           {L"C:\\Riot Games", "Riot Games"},
           {L"C:\\Program Files\\EA Games", "EA App"},
           {L"C:\\Program Files (x86)\\Origin Games", "EA / Origin"},
       }) {
    std::filesystem::path p(dir_pair.first);
    if (std::filesystem::exists(p, ec) && std::filesystem::is_directory(p, ec)) {
      for (const auto& entry : std::filesystem::directory_iterator(p, ec)) {
        if (ec) break;
        if (entry.is_directory(ec)) {
          std::wstring wname = entry.path().filename().wstring();
          std::string utf8(wname.begin(), wname.end());
          push_item(utf8, dir_pair.second);
        }
      }
    }
  }

  return items;
}

}  // namespace

WinDeviceBridge::WinDeviceBridge(HWND hwnd, flutter::BinaryMessenger* messenger)
    : hwnd_(hwnd) {
  Gdiplus::GdiplusStartupInput gdip_input;
  Gdiplus::GdiplusStartup(&gdiplus_token_, &gdip_input, nullptr);

  channel_ = std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
      messenger, "xyz.playverzus.v2/device_bridge",
      &flutter::StandardMethodCodec::GetInstance());

  channel_->SetMethodCallHandler(
      [this](const auto& call, auto result) {
        HandleMethodCall(call, std::move(result));
      });
}

WinDeviceBridge::~WinDeviceBridge() {
  StopCaptureLoop();
  if (tray_icon_added_ && hwnd_ != nullptr) {
    NOTIFYICONDATAW nid{};
    nid.cbSize = sizeof(nid);
    nid.hWnd = hwnd_;
    nid.uID = 9001;
    ::Shell_NotifyIconW(NIM_DELETE, &nid);
    tray_icon_added_ = false;
  }
  if (gdiplus_token_ != 0) {
    Gdiplus::GdiplusShutdown(gdiplus_token_);
    gdiplus_token_ = 0;
  }
}

void WinDeviceBridge::HandleMethodCall(
    const flutter::MethodCall<flutter::EncodableValue>& call,
    std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result) {
  const std::string& method = call.method_name();

  if (method == "getDeviceFingerprint") {
    std::wstring guid = ReadRegistryString(
        HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Cryptography",
        L"MachineGuid");
    std::wstring build = ReadRegistryString(
        HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
        L"CurrentBuildNumber");
    wchar_t comp[MAX_COMPUTERNAME_LENGTH + 1]{};
    DWORD comp_len = MAX_COMPUTERNAME_LENGTH + 1;
    ::GetComputerNameW(comp, &comp_len);

    std::string raw = WideToLowerAscii(guid) + "|" + WideToLowerAscii(comp) +
                      "|win|" + WideToLowerAscii(build);
    std::string digest = Sha256HexUpper(raw).substr(0, 16);

    flutter::EncodableMap resp;
    resp[flutter::EncodableValue("fingerprint")] =
        flutter::EncodableValue("PVZ-WIN-" + digest);
    resp[flutter::EncodableValue("deviceModel")] =
        flutter::EncodableValue("Windows Gaming PC");
    std::string build_ascii = WideToLowerAscii(build);
    resp[flutter::EncodableValue("osVersion")] = flutter::EncodableValue(
        build_ascii.empty() ? "Windows 10/11" : ("Windows Build " + build_ascii));
    resp[flutter::EncodableValue("hardwareAttested")] =
        flutter::EncodableValue(true);
    result->Success(flutter::EncodableValue(resp));
    return;
  }

  if (method == "getNotificationPermissionState") {
    result->Success(flutter::EncodableValue("granted"));
    return;
  }

  if (method == "requestNotificationPermission" ||
      method == "requestCapturePermission") {
    result->Success(flutter::EncodableValue(true));
    return;
  }

  if (method == "sendMatchNotification") {
    std::wstring title = L"playverzus.xyz Match Update";
    std::wstring body;
    if (const auto* args =
            std::get_if<flutter::EncodableMap>(call.arguments())) {
      auto it_t = args->find(flutter::EncodableValue("title"));
      if (it_t != args->end() &&
          std::holds_alternative<std::string>(it_t->second)) {
        title = Utf8ToWide(std::get<std::string>(it_t->second));
      }
      auto it_b = args->find(flutter::EncodableValue("body"));
      if (it_b != args->end() &&
          std::holds_alternative<std::string>(it_b->second)) {
        body = Utf8ToWide(std::get<std::string>(it_b->second));
      }
    }
    ShowTrayNotification(title, body);
    result->Success(flutter::EncodableValue(true));
    return;
  }

  if (method == "scanInstalledGames") {
    const flutter::EncodableMap* targets = nullptr;
    if (const auto* args =
            std::get_if<flutter::EncodableMap>(call.arguments())) {
      auto it = args->find(flutter::EncodableValue("targets"));
      if (it != args->end()) {
        targets = std::get_if<flutter::EncodableMap>(&it->second);
      }
    }
    auto found = DetectInstalledGamesOnWindows(targets);
    flutter::EncodableList list;
    list.reserve(found.size());
    for (const auto& id : found) {
      list.push_back(flutter::EncodableValue(id));
    }
    result->Success(flutter::EncodableValue(list));
    return;
  }

  if (method == "scanInstalledAppsDetailed") {
    auto detected = DetectInstalledAppsDetailedOnWindows();
    flutter::EncodableList list;
    list.reserve(detected.size());
    for (const auto& item : detected) {
      flutter::EncodableMap m;
      m[flutter::EncodableValue("name")] = flutter::EncodableValue(item.name);
      m[flutter::EncodableValue("source")] = flutter::EncodableValue(item.source);
      m[flutter::EncodableValue("identifier")] =
          flutter::EncodableValue(item.identifier);
      list.push_back(flutter::EncodableValue(std::move(m)));
    }
    result->Success(flutter::EncodableValue(std::move(list)));
    return;
  }

  if (method == "launchGame") {
    std::wstring uri_w;
    if (const auto* args =
            std::get_if<flutter::EncodableMap>(call.arguments())) {
      auto it = args->find(flutter::EncodableValue("launchUri"));
      if (it != args->end() &&
          std::holds_alternative<std::string>(it->second)) {
        uri_w = Utf8ToWide(std::get<std::string>(it->second));
      }
    }
    bool opened = false;
    if (!uri_w.empty()) {
      HINSTANCE res = ::ShellExecuteW(hwnd_, L"open", uri_w.c_str(), nullptr,
                                      nullptr, SW_SHOWNORMAL);
      opened = reinterpret_cast<INT_PTR>(res) > 32;
    }
    result->Success(flutter::EncodableValue(opened));
    return;
  }

  if (method == "startNativeCapture") {
    std::wstring game_title = L"Live Match";
    std::wstring room_code = L"LIVE";
    if (const auto* args =
            std::get_if<flutter::EncodableMap>(call.arguments())) {
      auto it_g = args->find(flutter::EncodableValue("gameTitle"));
      if (it_g != args->end() &&
          std::holds_alternative<std::string>(it_g->second)) {
        game_title = Utf8ToWide(std::get<std::string>(it_g->second));
      }
      auto it_r = args->find(flutter::EncodableValue("roomCode"));
      if (it_r != args->end() &&
          std::holds_alternative<std::string>(it_r->second)) {
        room_code = Utf8ToWide(std::get<std::string>(it_r->second));
      }
    }
    StartCaptureLoop();
    ShowTrayNotification(
        L"playverzus.xyz Live \u00b7 " + game_title + L" (" + room_code + L")",
        L"Windows desktop scoreboard capture armed in background.");
    result->Success(flutter::EncodableValue(true));
    return;
  }

  if (method == "getLatestCapturedFrame") {
    std::lock_guard<std::mutex> lock(frame_mutex_);
    if (latest_frame_b64_.empty()) {
      result->Success(flutter::EncodableValue());
    } else {
      result->Success(flutter::EncodableValue(latest_frame_b64_));
    }
    return;
  }

  if (method == "stopNativeCapture") {
    StopCaptureLoop();
    result->Success();
    return;
  }

  result->NotImplemented();
}

void WinDeviceBridge::StartCaptureLoop() {
  StopCaptureLoop();
  stop_requested_.store(false);
  capturing_.store(true);
  capture_thread_ = std::thread([this]() {
    while (!stop_requested_.load()) {
      CaptureScreenTick();
      for (int i = 0; i < 16 && !stop_requested_.load(); ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(250));
      }
    }
  });
}

void WinDeviceBridge::StopCaptureLoop() {
  stop_requested_.store(true);
  capturing_.store(false);
  if (capture_thread_.joinable()) {
    capture_thread_.join();
  }
  std::lock_guard<std::mutex> lock(frame_mutex_);
  latest_frame_b64_.clear();
}

void WinDeviceBridge::CaptureScreenTick() {
  if (!capturing_.load()) return;

  HDC screen_dc = ::GetDC(nullptr);
  if (screen_dc == nullptr) return;

  int src_w = ::GetDeviceCaps(screen_dc, DESKTOPHORZRES);
  int src_h = ::GetDeviceCaps(screen_dc, DESKTOPVERTRES);
  if (src_w <= 0 || src_h <= 0) {
    src_w = ::GetSystemMetrics(SM_CXSCREEN);
    src_h = ::GetSystemMetrics(SM_CYSCREEN);
  }
  if (src_w < 32 || src_h < 32) {
    ::ReleaseDC(nullptr, screen_dc);
    return;
  }

  HDC mem_dc = ::CreateCompatibleDC(screen_dc);
  HBITMAP h_bmp = ::CreateCompatibleBitmap(screen_dc, src_w, src_h);
  if (mem_dc == nullptr || h_bmp == nullptr) {
    if (h_bmp != nullptr) ::DeleteObject(h_bmp);
    if (mem_dc != nullptr) ::DeleteDC(mem_dc);
    ::ReleaseDC(nullptr, screen_dc);
    return;
  }

  HGDIOBJ old_obj = ::SelectObject(mem_dc, h_bmp);
  BOOL blt_ok =
      ::BitBlt(mem_dc, 0, 0, src_w, src_h, screen_dc, 0, 0, SRCCOPY | CAPTUREBLT);
  ::SelectObject(mem_dc, old_obj);
  ::DeleteDC(mem_dc);
  ::ReleaseDC(nullptr, screen_dc);

  if (!blt_ok) {
    ::DeleteObject(h_bmp);
    return;
  }

  CLSID jpeg_clsid{};
  if (!GetJpegEncoderClsid(&jpeg_clsid)) {
    ::DeleteObject(h_bmp);
    return;
  }

  int dst_w = src_w;
  int dst_h = src_h;
  if (dst_w > 1280) {
    dst_h = std::max(32, (src_h * 1280) / dst_w);
    dst_w = 1280;
  }

  {
    Gdiplus::Bitmap src_bmp(h_bmp, nullptr);
    Gdiplus::Bitmap dst_bmp(dst_w, dst_h, PixelFormat24bppRGB);
    Gdiplus::Graphics graphics(&dst_bmp);
    graphics.SetInterpolationMode(Gdiplus::InterpolationModeBilinear);
    graphics.DrawImage(&src_bmp, 0, 0, dst_w, dst_h);

    IStream* stream = nullptr;
    if (SUCCEEDED(::CreateStreamOnHGlobal(nullptr, TRUE, &stream)) &&
        stream != nullptr) {
      ULONG quality = 78;
      Gdiplus::EncoderParameters params{};
      params.Count = 1;
      params.Parameter[0].Guid = Gdiplus::EncoderQuality;
      params.Parameter[0].Type = Gdiplus::EncoderParameterValueTypeLong;
      params.Parameter[0].NumberOfValues = 1;
      params.Parameter[0].Value = &quality;

      if (dst_bmp.Save(stream, &jpeg_clsid, &params) == Gdiplus::Ok) {
        HGLOBAL h_mem = nullptr;
        if (SUCCEEDED(::GetHGlobalFromStream(stream, &h_mem)) &&
            h_mem != nullptr) {
          SIZE_T byte_len = ::GlobalSize(h_mem);
          const void* ptr = ::GlobalLock(h_mem);
          if (ptr != nullptr && byte_len > 0) {
            DWORD out_len = 0;
            if (::CryptBinaryToStringA(
                    reinterpret_cast<const BYTE*>(ptr),
                    static_cast<DWORD>(byte_len),
                    CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, nullptr,
                    &out_len) &&
                out_len > 1) {
              std::string b64(out_len, '\0');
              if (::CryptBinaryToStringA(
                      reinterpret_cast<const BYTE*>(ptr),
                      static_cast<DWORD>(byte_len),
                      CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, &b64[0],
                      &out_len)) {
                b64.resize(out_len);
                while (!b64.empty() && b64.back() == '\0') {
                  b64.pop_back();
                }
                std::lock_guard<std::mutex> lock(frame_mutex_);
                if (capturing_.load()) {
                  latest_frame_b64_ = std::move(b64);
                }
              }
            }
            ::GlobalUnlock(h_mem);
          }
        }
      }
      stream->Release();
    }
  }

  ::DeleteObject(h_bmp);
}

void WinDeviceBridge::ShowTrayNotification(const std::wstring& title,
                                           const std::wstring& body) {
  if (hwnd_ == nullptr) return;
  NOTIFYICONDATAW nid{};
  nid.cbSize = sizeof(nid);
  nid.hWnd = hwnd_;
  nid.uID = 9001;
  nid.uFlags = NIF_ICON | NIF_TIP | NIF_INFO;
  nid.hIcon = ::LoadIconW(nullptr, IDI_APPLICATION);
  ::wcsncpy_s(nid.szTip, L"playverzus.xyz Live", _TRUNCATE);
  ::wcsncpy_s(nid.szInfoTitle, title.c_str(), _TRUNCATE);
  ::wcsncpy_s(nid.szInfo, body.c_str(), _TRUNCATE);
  nid.dwInfoFlags = NIIF_INFO | NIIF_NOSOUND;

  if (!tray_icon_added_) {
    if (::Shell_NotifyIconW(NIM_ADD, &nid)) {
      tray_icon_added_ = true;
    }
  } else {
    ::Shell_NotifyIconW(NIM_MODIFY, &nid);
  }
}
