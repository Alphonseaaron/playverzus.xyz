import 'dart:js_interop';
import 'dart:js_interop_unsafe';

String collectWebFingerprintSignals() {
  try {
    final nav = globalContext.getProperty<JSObject?>('navigator'.toJS);
    final scr = globalContext.getProperty<JSObject?>('screen'.toJS);
    final ua = (nav?.getProperty<JSAny?>('userAgent'.toJS)?.dartify() ?? '')
        .toString();
    final lang = (nav?.getProperty<JSAny?>('language'.toJS)?.dartify() ?? '')
        .toString();
    final cores =
        (nav?.getProperty<JSAny?>('hardwareConcurrency'.toJS)?.dartify() ?? '')
            .toString();
    final plat = (nav?.getProperty<JSAny?>('platform'.toJS)?.dartify() ?? '')
        .toString();
    final sw = (scr?.getProperty<JSAny?>('width'.toJS)?.dartify() ?? '')
        .toString();
    final sh = (scr?.getProperty<JSAny?>('height'.toJS)?.dartify() ?? '')
        .toString();
    final tz = DateTime.now().timeZoneOffset.inMinutes.toString();
    return '$ua|$lang|$cores|$plat|${sw}x$sh|$tz';
  } catch (_) {
    return 'web-fallback-${DateTime.now().timeZoneOffset.inMinutes}';
  }
}

/// Inspects browser navigator.userAgent & platform to identify the true visitor OS.
String detectWebOsKey() {
  try {
    final nav = globalContext.getProperty<JSObject?>('navigator'.toJS);
    final ua = (nav?.getProperty<JSAny?>('userAgent'.toJS)?.dartify() ?? '')
        .toString()
        .toLowerCase();
    final plat = (nav?.getProperty<JSAny?>('platform'.toJS)?.dartify() ?? '')
        .toString()
        .toLowerCase();

    if (ua.contains('iphone') ||
        ua.contains('ipad') ||
        ua.contains('ipod') ||
        (plat.contains('mac') && ua.contains('mobile'))) {
      return 'ios';
    }
    if (ua.contains('android')) {
      return 'android';
    }
    if (ua.contains('mac os x') || ua.contains('macintosh') || plat.contains('mac')) {
      return 'macos';
    }
    if (ua.contains('windows') || plat.contains('win')) {
      return 'windows';
    }
    if (ua.contains('linux') || plat.contains('linux')) {
      return 'linux';
    }
  } catch (_) {}
  return 'windows';
}

String getWebNotificationPermissionState() {
  try {
    final notifCtor = globalContext.getProperty<JSObject?>('Notification'.toJS);
    if (notifCtor == null) return 'unsupported';
    return (notifCtor.getProperty<JSAny?>('permission'.toJS)?.dartify() ??
            'default')
        .toString();
  } catch (_) {
    return 'default';
  }
}

Future<bool> requestWebNotificationPermission() async {
  try {
    final notifCtor = globalContext.getProperty<JSObject?>('Notification'.toJS);
    if (notifCtor == null) return false;
    final current =
        (notifCtor.getProperty<JSAny?>('permission'.toJS)?.dartify() ?? '')
            .toString();
    if (current == 'granted') return true;
    if (current == 'denied') return false;
    final promise = notifCtor.callMethod<JSPromise<JSAny?>?>(
      'requestPermission'.toJS,
    );
    if (promise == null) return false;
    final res = await promise.toDart;
    return res?.dartify()?.toString() == 'granted';
  } catch (_) {
    return false;
  }
}

/// Triggers the real browser Screen/Window Share picker (`getDisplayMedia`) and
/// retains the active stream handle so live matches snapshot frames silently without re-prompting.
Future<bool> requestWebDisplayCapturePermission() async {
  try {
    final existing = globalContext.getProperty<JSObject?>('__pvzDisplayStream'.toJS);
    if (existing != null && _hasLiveVideoTrack(existing)) {
      return true;
    }

    final nav = globalContext.getProperty<JSObject?>('navigator'.toJS);
    final mediaDevices = nav?.getProperty<JSObject?>('mediaDevices'.toJS);
    if (mediaDevices == null) return false;

    final constraints = JSObject();
    constraints.setProperty('video'.toJS, true.toJS);
    constraints.setProperty('audio'.toJS, false.toJS);

    final promise = mediaDevices.callMethod<JSPromise<JSAny?>?>(
      'getDisplayMedia'.toJS,
      constraints,
    );
    if (promise == null) return false;

    final streamAny = await promise.toDart;
    final stream = streamAny as JSObject?;
    if (stream == null) return false;

    globalContext.setProperty('__pvzDisplayStream'.toJS, stream);
    return true;
  } catch (_) {
    return false;
  }
}

bool _hasLiveVideoTrack(JSObject stream) {
  try {
    final tracks = stream.callMethod<JSObject?>('getVideoTracks'.toJS);
    final len =
        (tracks?.getProperty<JSAny?>('length'.toJS)?.dartify() as num?)?.toInt() ?? 0;
    if (len <= 0) return false;
    final first = tracks?.getProperty<JSObject?>('0'.toJS);
    final state =
        (first?.getProperty<JSAny?>('readyState'.toJS)?.dartify() ?? '').toString();
    return state == 'live';
  } catch (_) {
    return false;
  }
}

/// Captures a scaled JPEG frame (`<= 1280px` wide) as raw base64 from the shared game window/screen.
Future<String?> captureWebDisplayFrameBase64() async {
  try {
    final stream = globalContext.getProperty<JSObject?>('__pvzDisplayStream'.toJS);
    if (stream == null || !_hasLiveVideoTrack(stream)) {
      stopWebDisplayCapture();
      return null;
    }

    final doc = globalContext.getProperty<JSObject?>('document'.toJS);
    if (doc == null) return null;

    var video = globalContext.getProperty<JSObject?>('__pvzCaptureVideo'.toJS);
    if (video == null) {
      video = doc.callMethod<JSObject?>('createElement'.toJS, 'video'.toJS);
      if (video == null) return null;
      video.setProperty('muted'.toJS, true.toJS);
      video.setProperty('playsInline'.toJS, true.toJS);
      globalContext.setProperty('__pvzCaptureVideo'.toJS, video);
    }

    final currentSrc = video.getProperty<JSAny?>('srcObject'.toJS);
    if (currentSrc != stream) {
      video.setProperty('srcObject'.toJS, stream);
      try {
        final playPromise = video.callMethod<JSPromise<JSAny?>?>('play'.toJS);
        if (playPromise != null) {
          await playPromise.toDart;
        }
      } catch (_) {}
    }

    final vw =
        (video.getProperty<JSAny?>('videoWidth'.toJS)?.dartify() as num?)?.toInt() ?? 0;
    final vh =
        (video.getProperty<JSAny?>('videoHeight'.toJS)?.dartify() as num?)?.toInt() ?? 0;
    if (vw < 32 || vh < 32) return null;

    var targetW = vw;
    var targetH = vh;
    if (targetW > 1280) {
      targetH = ((vh * 1280) / targetW).round().clamp(32, 1280);
      targetW = 1280;
    }

    var canvas = globalContext.getProperty<JSObject?>('__pvzCaptureCanvas'.toJS);
    if (canvas == null) {
      canvas = doc.callMethod<JSObject?>('createElement'.toJS, 'canvas'.toJS);
      if (canvas == null) return null;
      globalContext.setProperty('__pvzCaptureCanvas'.toJS, canvas);
    }
    canvas.setProperty('width'.toJS, targetW.toJS);
    canvas.setProperty('height'.toJS, targetH.toJS);

    final ctx = canvas.callMethod<JSObject?>('getContext'.toJS, '2d'.toJS);
    if (ctx == null) return null;
    ctx.callMethodVarArgs<JSAny?>(
      'drawImage'.toJS,
      [
        video,
        0.toJS,
        0.toJS,
        targetW.toJS,
        targetH.toJS,
      ],
    );

    final dataUrl = canvas
        .callMethod<JSAny?>('toDataURL'.toJS, 'image/jpeg'.toJS, 0.78.toJS)
        ?.dartify()
        ?.toString();
    if (dataUrl == null || !dataUrl.contains(',')) return null;
    return dataUrl.split(',').last;
  } catch (_) {
    return null;
  }
}

void stopWebDisplayCapture() {
  try {
    final stream = globalContext.getProperty<JSObject?>('__pvzDisplayStream'.toJS);
    final tracks = stream?.callMethod<JSObject?>('getTracks'.toJS);
    final len =
        (tracks?.getProperty<JSAny?>('length'.toJS)?.dartify() as num?)?.toInt() ?? 0;
    for (int i = 0; i < len; i++) {
      final t = tracks?.getProperty<JSObject?>(i.toString().toJS);
      t?.callMethod<JSAny?>('stop'.toJS);
    }
  } catch (_) {}
  try {
    final video = globalContext.getProperty<JSObject?>('__pvzCaptureVideo'.toJS);
    video?.setProperty('srcObject'.toJS, null);
  } catch (_) {}
  try {
    globalContext.setProperty('__pvzDisplayStream'.toJS, null);
    globalContext.setProperty('__pvzCaptureVideo'.toJS, null);
    globalContext.setProperty('__pvzCaptureCanvas'.toJS, null);
  } catch (_) {}
}

Future<bool> sendWebOsNotification({
  required String title,
  required String body,
}) async {
  try {
    final notifCtor =
        globalContext.getProperty<JSFunction?>('Notification'.toJS);
    if (notifCtor == null) return false;
    final perm =
        (notifCtor.getProperty<JSAny?>('permission'.toJS)?.dartify() ?? '')
            .toString();
    if (perm != 'granted') return false;
    final opts = JSObject();
    opts.setProperty('body'.toJS, body.toJS);
    opts.setProperty('icon'.toJS, 'favicon.png'.toJS);
    opts.setProperty('tag'.toJS, 'playverzus_live_match'.toJS);
    notifCtor.callAsConstructor<JSObject>(title.toJS, opts);
    return true;
  } catch (_) {
    return false;
  }
}

Future<bool> checkWebAssetAvailable(String url) async {
  try {
    final init = JSObject();
    init.setProperty('method'.toJS, 'HEAD'.toJS);
    final promise = globalContext.callMethod<JSPromise<JSAny?>?>(
      'fetch'.toJS,
      url.toJS,
      init,
    );
    if (promise == null) return false;
    final res = (await promise.toDart) as JSObject?;
    if (res == null) return false;
    final ok = res.getProperty<JSAny?>('ok'.toJS)?.dartify() == true;
    if (!ok) return false;
    final headers = res.getProperty<JSObject?>('headers'.toJS);
    final ct = (headers
                ?.callMethod<JSAny?>('get'.toJS, 'content-type'.toJS)
                ?.dartify() ??
            '')
        .toString()
        .toLowerCase();
    // Avoid mistaking Next.js SPA HTML fallback / 404 pages for a binary installer
    if (ct.contains('text/html')) return false;
    return true;
  } catch (_) {
    return false;
  }
}

bool isWebAppInstallReady() {
  try {
    return globalContext.getProperty<JSObject?>('__pvzDeferredInstallPrompt'.toJS) !=
        null;
  } catch (_) {
    return false;
  }
}

Future<bool> promptWebAppInstall() async {
  try {
    final promptObj =
        globalContext.getProperty<JSObject?>('__pvzDeferredInstallPrompt'.toJS);
    if (promptObj == null) return false;
    final p = promptObj.callMethod<JSPromise<JSAny?>?>('prompt'.toJS);
    if (p != null) {
      await p.toDart;
    }
    final choicePromise =
        promptObj.getProperty<JSPromise<JSAny?>?>('userChoice'.toJS);
    if (choicePromise != null) {
      final choice = (await choicePromise.toDart) as JSObject?;
      final outcome =
          (choice?.getProperty<JSAny?>('outcome'.toJS)?.dartify() ?? '')
              .toString();
      globalContext.setProperty('__pvzDeferredInstallPrompt'.toJS, null);
      if (outcome == 'accepted') {
        try {
          final ls = globalContext.getProperty<JSObject?>('localStorage'.toJS);
          ls?.callMethod<JSAny?>(
            'setItem'.toJS,
            'playverzus_app_installed'.toJS,
            '1'.toJS,
          );
        } catch (_) {}
      }
      return outcome == 'accepted';
    }
    return true;
  } catch (_) {
    return false;
  }
}

/// Returns true when running inside the installed PWA standalone window,
/// iOS home-screen web app, or after user completed PWA install on this device.
bool isRunningStandaloneApp() {
  try {
    final nav = globalContext.getProperty<JSObject?>('navigator'.toJS);
    if (nav?.getProperty<JSAny?>('standalone'.toJS)?.dartify() == true) {
      return true;
    }
    for (final q in const [
      '(display-mode: standalone)',
      '(display-mode: window-controls-overlay)',
      '(display-mode: fullscreen)',
    ]) {
      final mq = globalContext.callMethod<JSObject?>('matchMedia'.toJS, q.toJS);
      if (mq?.getProperty<JSAny?>('matches'.toJS)?.dartify() == true) {
        return true;
      }
    }
    final ls = globalContext.getProperty<JSObject?>('localStorage'.toJS);
    final flag = ls
        ?.callMethod<JSAny?>('getItem'.toJS, 'playverzus_app_installed'.toJS)
        ?.dartify()
        ?.toString();
    if (flag == '1') return true;
  } catch (_) {}
  return false;
}

bool hasPendingWebUpdate() {
  try {
    final ready = globalContext
        .getProperty<JSAny?>('__pvzSwUpdateReady'.toJS)
        ?.dartify();
    return ready == true;
  } catch (_) {
    return false;
  }
}

void checkWebServiceWorkerUpdate() {
  try {
    globalContext.callMethod<JSAny?>('__pvzCheckSwUpdate'.toJS);
  } catch (_) {}
}

void applyWebAppUpdate() {
  try {
    globalContext.callMethod<JSAny?>('__pvzApplySwUpdate'.toJS);
  } catch (_) {}
}

bool hasWebDirectoryScanner() {
  try {
    final res = globalContext
        .callMethod<JSAny?>('__pvzHasDirectoryPicker'.toJS)
        ?.dartify();
    return res == true;
  } catch (_) {
    return false;
  }
}

Future<String> pickAndScanWebGameDirectory() async {
  try {
    final promise = globalContext
        .callMethod<JSPromise<JSAny?>?>('__pvzScanDirectory'.toJS);
    if (promise == null) {
      return '{"ok":false,"reason":"unsupported","items":[]}';
    }
    final res = await promise.toDart;
    return res?.dartify()?.toString() ??
        '{"ok":false,"reason":"error","items":[]}';
  } catch (_) {
    return '{"ok":false,"reason":"error","items":[]}';
  }
}
