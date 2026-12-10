#include "device_bridge.h"

#include <gdk/gdk.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <gio/gio.h>
#include <glib.h>
#include <glib/gstdio.h>

#include <algorithm>
#include <cstring>
#include <fstream>
#include <set>
#include <sstream>
#include <string>
#include <vector>

namespace {

guint g_capture_timer_id = 0;
gchar* g_latest_frame_b64 = nullptr;

std::string ToLowerAscii(std::string s) {
  for (size_t i = 0; i < s.size(); ++i) {
    if (s[i] >= 'A' && s[i] <= 'Z') {
      s[i] = static_cast<char>(s[i] - 'A' + 'a');
    }
  }
  return s;
}

std::string ReadMachineId() {
  const char* candidates[] = {"/etc/machine-id", "/var/lib/dbus/machine-id"};
  for (const char* path : candidates) {
    gchar* contents = nullptr;
    gsize len = 0;
    if (g_file_get_contents(path, &contents, &len, nullptr) && contents != nullptr) {
      std::string out(contents, len);
      g_free(contents);
      while (!out.empty() &&
             (out.back() == '\n' || out.back() == '\r' || out.back() == ' ')) {
        out.pop_back();
      }
      if (!out.empty()) return out;
    }
  }
  const gchar* host = g_get_host_name();
  return host != nullptr ? std::string(host) : std::string("linux-host");
}

void StoreEncodedPixbuf(GdkPixbuf* raw_pixbuf) {
  if (raw_pixbuf == nullptr) return;

  const int orig_w = gdk_pixbuf_get_width(raw_pixbuf);
  const int orig_h = gdk_pixbuf_get_height(raw_pixbuf);
  if (orig_w < 32 || orig_h < 32) return;

  GdkPixbuf* target_pixbuf = raw_pixbuf;
  GdkPixbuf* scaled_pixbuf = nullptr;
  if (orig_w > 1280) {
    const int dst_h = std::max(32, (orig_h * 1280) / orig_w);
    scaled_pixbuf = gdk_pixbuf_scale_simple(raw_pixbuf, 1280, dst_h, GDK_INTERP_BILINEAR);
    if (scaled_pixbuf != nullptr) {
      target_pixbuf = scaled_pixbuf;
    }
  }

  gchar* jpeg_buf = nullptr;
  gsize jpeg_len = 0;
  if (gdk_pixbuf_save_to_buffer(target_pixbuf, &jpeg_buf, &jpeg_len, "jpeg", nullptr,
                                "quality", "78", nullptr) &&
      jpeg_buf != nullptr && jpeg_len > 0) {
    g_free(g_latest_frame_b64);
    g_latest_frame_b64 = g_base64_encode(reinterpret_cast<const guchar*>(jpeg_buf), jpeg_len);
    g_free(jpeg_buf);
  }

  if (scaled_pixbuf != nullptr) {
    g_object_unref(scaled_pixbuf);
  }
}

gboolean CaptureTickCb(gpointer user_data) {
  (void)user_data;

  // Primary X11 root-window capture via GDK
  GdkWindow* root = gdk_get_default_root_window();
  if (root != nullptr) {
    const int w = gdk_window_get_width(root);
    const int h = gdk_window_get_height(root);
    if (w >= 32 && h >= 32) {
      GdkPixbuf* pix = gdk_pixbuf_get_from_window(root, 0, 0, w, h);
      if (pix != nullptr) {
        StoreEncodedPixbuf(pix);
        g_object_unref(pix);
        return G_SOURCE_CONTINUE;
      }
    }
  }

  // Fallback for wlroots / Wayland compositors if grim is installed
  gchar* grim_path = g_find_program_in_path("grim");
  if (grim_path != nullptr) {
    std::string tmp_path = std::string(g_get_tmp_dir()) + "/pvz_capture_latest.png";
    const gchar* argv[] = {grim_path, "-t", "png", tmp_path.c_str(), nullptr};
    gint exit_status = 1;
    if (g_spawn_sync(nullptr, const_cast<gchar**>(argv), nullptr,
                     static_cast<GSpawnFlags>(G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL),
                     nullptr, nullptr, nullptr, nullptr, &exit_status, nullptr) &&
        exit_status == 0) {
      GdkPixbuf* pix = gdk_pixbuf_new_from_file(tmp_path.c_str(), nullptr);
      if (pix != nullptr) {
        StoreEncodedPixbuf(pix);
        g_object_unref(pix);
      }
      g_remove(tmp_path.c_str());
    }
    g_free(grim_path);
  }

  return G_SOURCE_CONTINUE;
}

void StartCaptureLoop() {
  if (g_capture_timer_id != 0) {
    g_source_remove(g_capture_timer_id);
    g_capture_timer_id = 0;
  }
  CaptureTickCb(nullptr);
  g_capture_timer_id = g_timeout_add_seconds(4, CaptureTickCb, nullptr);
}

void StopCaptureLoop() {
  if (g_capture_timer_id != 0) {
    g_source_remove(g_capture_timer_id);
    g_capture_timer_id = 0;
  }
  g_free(g_latest_frame_b64);
  g_latest_frame_b64 = nullptr;
}

void SendLinuxDesktopNotification(const char* title, const char* body) {
  gchar* notify_send = g_find_program_in_path("notify-send");
  if (notify_send == nullptr) return;
  const gchar* argv[] = {
      notify_send, "--app-name=playverzus.xyz", title, body, nullptr};
  g_spawn_async(nullptr, const_cast<gchar**>(argv), nullptr,
                static_cast<GSpawnFlags>(G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL),
                nullptr, nullptr, nullptr, nullptr);
  g_free(notify_send);
}

void CollectDirEntriesLower(const std::string& dir, std::set<std::string>& out) {
  GDir* handle = g_dir_open(dir.c_str(), 0, nullptr);
  if (handle == nullptr) return;
  const gchar* name = nullptr;
  while ((name = g_dir_read_name(handle)) != nullptr) {
    out.insert(ToLowerAscii(name));
  }
  g_dir_close(handle);
}

FlValue* DetectInstalledLinuxGames(FlValue* targets) {
  std::set<std::string> signals;
  const gchar* home = g_get_home_dir();
  if (home != nullptr) {
    std::string h(home);
    CollectDirEntriesLower(h + "/.local/share/Steam/steamapps/common", signals);
    CollectDirEntriesLower(h + "/.steam/steam/steamapps/common", signals);
    CollectDirEntriesLower(h + "/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common",
                           signals);
  }

  struct GameKeywords {
    const char* id;
    const char* kw;
  };
  static const GameKeywords kMap[] = {
      {"cs2", "counter-strike"},
      {"dota2", "dota 2"},
      {"rl", "rocketleague"},
      {"apex", "apex"},
      {"pubgpc", "pubg"},
      {"tekken8", "tekken"},
      {"mk11", "mortal kombat"},
  };

  g_autoptr(FlValue) result = fl_value_new_list();
  if (targets != nullptr && fl_value_get_type(targets) == FL_VALUE_TYPE_MAP) {
    const size_t n = fl_value_get_length(targets);
    for (size_t i = 0; i < n; ++i) {
      FlValue* k = fl_value_get_map_key(targets, i);
      FlValue* v = fl_value_get_map_value(targets, i);
      if (fl_value_get_type(k) != FL_VALUE_TYPE_STRING ||
          fl_value_get_type(v) != FL_VALUE_TYPE_STRING) {
        continue;
      }
      std::string game_id = fl_value_get_string(k);
      std::string proc = ToLowerAscii(fl_value_get_string(v));
      auto dot = proc.rfind('.');
      if (dot != std::string::npos) proc = proc.substr(0, dot);

      const char* extra_kw = nullptr;
      for (const auto& item : kMap) {
        if (game_id == item.id) {
          extra_kw = item.kw;
          break;
        }
      }
      bool matched = false;
      for (const auto& sig : signals) {
        if ((!proc.empty() && sig.find(proc) != std::string::npos) ||
            (extra_kw != nullptr && sig.find(extra_kw) != std::string::npos)) {
          matched = true;
          break;
        }
      }
      if (matched) {
        fl_value_append(result, fl_value_new_string(game_id.c_str()));
      }
    }
  }
  return fl_value_ref(result);
}

std::string ExtractLinuxAcfField(const std::string& text, const std::string& key) {
  std::string needle = "\"" + key + "\"";
  std::istringstream iss(text);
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

FlValue* DetectInstalledLinuxAppsDetailed() {
  g_autoptr(FlValue) result = fl_value_new_list();
  std::set<std::string> seen;

  auto push_item = [&](const std::string& name, const std::string& source) {
    if (name.empty()) return;
    std::string lower = ToLowerAscii(name);
    if (lower == "steamworks shared" ||
        lower == "steam controller configs" ||
        lower.rfind("steamlinuxruntime", 0) == 0 ||
        lower.rfind("proton", 0) == 0) {
      return;
    }
    if (seen.insert(lower + "|" + source).second) {
      g_autoptr(FlValue) m = fl_value_new_map();
      fl_value_set_string_take(m, "name", fl_value_new_string(name.c_str()));
      fl_value_set_string_take(m, "source", fl_value_new_string(source.c_str()));
      fl_value_set_string_take(m, "identifier", fl_value_new_string(name.c_str()));
      fl_value_append(result, m);
    }
  };

  const gchar* home = g_get_home_dir();
  if (home != nullptr) {
    std::string h(home);
    const std::vector<std::string> steam_roots = {
        h + "/.local/share/Steam/steamapps",
        h + "/.steam/steam/steamapps",
        h + "/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps",
    };
    for (const auto& sroot : steam_roots) {
      GDir* dir = g_dir_open(sroot.c_str(), 0, nullptr);
      if (dir != nullptr) {
        const gchar* fname = nullptr;
        while ((fname = g_dir_read_name(dir)) != nullptr) {
          std::string fn(fname);
          if (fn.rfind("appmanifest_", 0) == 0 &&
              fn.size() > 4 && fn.substr(fn.size() - 4) == ".acf") {
            std::ifstream acf(sroot + "/" + fn);
            std::string txt((std::istreambuf_iterator<char>(acf)),
                            std::istreambuf_iterator<char>());
            std::string gname = ExtractLinuxAcfField(txt, "name");
            if (!gname.empty()) push_item(gname, "Steam");
          }
        }
        g_dir_close(dir);
      }
      std::set<std::string> folders;
      CollectDirEntriesLower(sroot + "/common", folders);
      for (const auto& folder : folders) {
        push_item(folder, "Steam");
      }
    }
  }
  return fl_value_ref(result);
}

void MethodCallHandler(FlMethodChannel* channel,
                       FlMethodCall* method_call,
                       gpointer user_data) {
  (void)channel;
  (void)user_data;
  const gchar* method = fl_method_call_get_name(method_call);
  FlValue* args = fl_method_call_get_args(method_call);

  g_autoptr(FlMethodResponse) response = nullptr;

  if (std::strcmp(method, "getDeviceFingerprint") == 0) {
    std::string seed = ReadMachineId() + "|linux|desktop";
    gchar* sha = g_compute_checksum_for_string(
        G_CHECKSUM_SHA256, seed.c_str(), static_cast<gssize>(seed.size()));
    std::string hex = sha != nullptr ? std::string(sha).substr(0, 16) : "LINUX00000000000";
    g_free(sha);
    for (size_t i = 0; i < hex.size(); ++i) {
      if (hex[i] >= 'a' && hex[i] <= 'z') {
        hex[i] = static_cast<char>(hex[i] - 'a' + 'A');
      }
    }
    std::string fp = "PVZ-LIN-" + hex;

    g_autoptr(FlValue) map = fl_value_new_map();
    fl_value_set_string_take(map, "fingerprint", fl_value_new_string(fp.c_str()));
    fl_value_set_string_take(map, "deviceModel", fl_value_new_string("Linux Desktop"));
    fl_value_set_string_take(map, "osVersion", fl_value_new_string("Linux GTK"));
    fl_value_set_string_take(map, "hardwareAttested", fl_value_new_bool(TRUE));
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(map));
  } else if (std::strcmp(method, "getNotificationPermissionState") == 0) {
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(fl_value_new_string("granted")));
  } else if (std::strcmp(method, "requestNotificationPermission") == 0) {
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(fl_value_new_bool(TRUE)));
  } else if (std::strcmp(method, "requestCapturePermission") == 0) {
    g_autofree gchar* grim = g_find_program_in_path("grim");
    gboolean supported = (gdk_get_default_root_window() != nullptr) || (grim != nullptr);
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(fl_value_new_bool(supported)));
  } else if (std::strcmp(method, "sendMatchNotification") == 0) {
    const char* title = "playverzus.xyz Match Update";
    const char* body = "";
    if (args != nullptr && fl_value_get_type(args) == FL_VALUE_TYPE_MAP) {
      FlValue* t = fl_value_lookup_string(args, "title");
      FlValue* b = fl_value_lookup_string(args, "body");
      if (t != nullptr && fl_value_get_type(t) == FL_VALUE_TYPE_STRING) {
        title = fl_value_get_string(t);
      }
      if (b != nullptr && fl_value_get_type(b) == FL_VALUE_TYPE_STRING) {
        body = fl_value_get_string(b);
      }
    }
    SendLinuxDesktopNotification(title, body);
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(fl_value_new_bool(TRUE)));
  } else if (std::strcmp(method, "scanInstalledGames") == 0) {
    FlValue* targets = (args != nullptr && fl_value_get_type(args) == FL_VALUE_TYPE_MAP)
                           ? fl_value_lookup_string(args, "targets")
                           : nullptr;
    g_autoptr(FlValue) found = DetectInstalledLinuxGames(targets);
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(found));
  } else if (std::strcmp(method, "scanInstalledAppsDetailed") == 0) {
    g_autoptr(FlValue) items = DetectInstalledLinuxAppsDetailed();
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(items));
  } else if (std::strcmp(method, "launchGame") == 0) {
    gboolean opened = FALSE;
    if (args != nullptr && fl_value_get_type(args) == FL_VALUE_TYPE_MAP) {
      FlValue* u = fl_value_lookup_string(args, "launchUri");
      if (u != nullptr && fl_value_get_type(u) == FL_VALUE_TYPE_STRING) {
        const char* uri = fl_value_get_string(u);
        if (uri != nullptr && uri[0] != '\0') {
          opened = g_app_info_launch_default_for_uri(uri, nullptr, nullptr);
        }
      }
    }
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(fl_value_new_bool(opened)));
  } else if (std::strcmp(method, "startNativeCapture") == 0) {
    StartCaptureLoop();
    SendLinuxDesktopNotification("playverzus.xyz Live", "Linux background scoreboard capture active.");
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(fl_value_new_bool(TRUE)));
  } else if (std::strcmp(method, "getLatestCapturedFrame") == 0) {
    if (g_latest_frame_b64 != nullptr) {
      response = FL_METHOD_RESPONSE(
          fl_method_success_response_new(fl_value_new_string(g_latest_frame_b64)));
    } else {
      response = FL_METHOD_RESPONSE(fl_method_success_response_new(nullptr));
    }
  } else if (std::strcmp(method, "stopNativeCapture") == 0) {
    StopCaptureLoop();
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(nullptr));
  } else {
    response = FL_METHOD_RESPONSE(fl_method_not_implemented_response_new());
  }

  fl_method_call_respond(method_call, response, nullptr);
}

}  // namespace

FlMethodChannel* playverzus_register_device_bridge(FlPluginRegistry* registry) {
  FlPluginRegistrar* registrar =
      fl_plugin_registry_get_registrar_for_plugin(registry, "PlayverzusDeviceBridge");
  g_autoptr(FlStandardMethodCodec) codec = fl_standard_method_codec_new();
  FlMethodChannel* channel = fl_method_channel_new(
      fl_plugin_registrar_get_messenger(registrar),
      "xyz.playverzus.v2/device_bridge",
      FL_METHOD_CODEC(codec));
  fl_method_channel_set_method_call_handler(channel, MethodCallHandler, nullptr, nullptr);
  return channel;
}

void playverzus_dispose_device_bridge() {
  StopCaptureLoop();
}
