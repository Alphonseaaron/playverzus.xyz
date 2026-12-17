import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
// ignore: depend_on_referenced_packages
import 'package:web_socket_channel/web_socket_channel.dart';
import '../../core/config/app_config.dart';
import '../../core/network/api_client.dart';
import 'board_models.dart';

/// Real-time Board Arena transport combining Engine.IO v4 WebSocket (`/ws` on
/// NestJS `RealtimeGateway`) with adaptive 1.5s REST fallback polling so moves
/// propagate instantaneously even behind strict proxies.
class BoardSyncClient {
  final String matchId;
  final String variantParam;
  final void Function(BoardMatchState state) onState;

  WebSocketChannel? _channel;
  StreamSubscription? _sub;
  Timer? _pingTimer;
  Timer? _pollTimer;
  bool _disposed = false;
  int _lastVersion = 0;

  BoardSyncClient({
    required this.matchId,
    required this.variantParam,
    required this.onState,
  });

  Uri _socketIoWsUri() {
    if (kIsWeb) {
      // Vercel proxies HTTPS `/api/*`, while Socket.IO WebSockets connect directly to Render API
      final host = Uri.base.host.toLowerCase();
      if (host.contains('playverzus.xyz') || host.endsWith('.vercel.app')) {
        return Uri.parse('wss://playverzus-api.onrender.com/socket.io/?EIO=4&transport=websocket');
      }
      final scheme = Uri.base.scheme == 'https' ? 'wss' : 'ws';
      final port = Uri.base.hasPort ? ':${Uri.base.port}' : '';
      return Uri.parse('$scheme://${Uri.base.host}$port/socket.io/?EIO=4&transport=websocket');
    }
    final api = Uri.parse(AppConfig.apiBaseUrl);
    final scheme = api.scheme == 'https' ? 'wss' : 'ws';
    final port = api.hasPort ? ':${api.port}' : '';
    return Uri.parse('$scheme://${api.host}$port/socket.io/?EIO=4&transport=websocket');
  }

  Future<BoardMatchState> fetchInitial() async {
    final res = await ApiClient.get(
      '/board-games/$matchId',
      queryParameters: {'variant': variantParam},
      forceRefresh: true,
    );
    final state = BoardMatchState.fromJson(Map<String, dynamic>.from(res as Map));
    _emitIfNewer(state);
    return state;
  }

  void startListening() {
    if (_disposed) return;
    _connectSocket();
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(milliseconds: 1600), (_) {
      if (_disposed) return;
      _pollOnce();
    });
  }

  void _connectSocket() {
    try {
      final uri = _socketIoWsUri();
      _channel = WebSocketChannel.connect(uri);
      _sub = _channel!.stream.listen(
        (raw) {
          if (_disposed) return;
          final msg = raw.toString();
          if (msg.startsWith('0')) {
            // Engine.IO handshake -> join NestJS `/ws` namespace
            _channel?.sink.add('40/ws,');
            final intervalMs = 25000;
            _pingTimer?.cancel();
            _pingTimer = Timer.periodic(Duration(milliseconds: intervalMs), (_) {
              if (!_disposed) _channel?.sink.add('2');
            });
          } else if (msg == '2') {
            _channel?.sink.add('3');
          } else if (msg.startsWith('40/ws')) {
            _channel?.sink.add(
              '42/ws,${jsonEncode(['subscribe', {'room': 'match:$matchId'}])}',
            );
          } else if (msg.startsWith('42/ws,')) {
            final jsonPart = msg.substring('42/ws,'.length);
            final decoded = jsonDecode(jsonPart);
            if (decoded is List &&
                decoded.length >= 2 &&
                decoded[0] == 'board:state' &&
                decoded[1] is Map) {
              final next = BoardMatchState.fromJson(
                Map<String, dynamic>.from(decoded[1] as Map),
              );
              _emitIfNewer(next);
            }
          }
        },
        onError: (_) {},
        onDone: () {},
        cancelOnError: false,
      );
    } catch (_) {}
  }

  Future<void> _pollOnce() async {
    try {
      final res = await ApiClient.get(
        '/board-games/$matchId',
        queryParameters: {'variant': variantParam},
        forceRefresh: true,
      );
      if (_disposed || res is! Map) return;
      final next = BoardMatchState.fromJson(Map<String, dynamic>.from(res));
      _emitIfNewer(next);
    } catch (_) {}
  }

  void _emitIfNewer(BoardMatchState next) {
    if (next.version >= _lastVersion) {
      _lastVersion = next.version;
      onState(next);
    }
  }

  Future<BoardMatchState> sendMove(String from, String to, {String? promotion}) async {
    final res = await ApiClient.post(
      '/board-games/$matchId/move',
      data: {
        'from': from,
        'to': to,
        if (promotion != null) 'promotion': promotion,
      },
    );
    final next = BoardMatchState.fromJson(Map<String, dynamic>.from(res as Map));
    _emitIfNewer(next);
    return next;
  }

  Future<BoardMatchState> sendResign() async {
    final res = await ApiClient.post('/board-games/$matchId/resign');
    final next = BoardMatchState.fromJson(Map<String, dynamic>.from(res as Map));
    _emitIfNewer(next);
    return next;
  }

  Future<BoardMatchState> sendDrawAction(String action) async {
    final res = await ApiClient.post(
      '/board-games/$matchId/draw',
      data: {'action': action},
    );
    final next = BoardMatchState.fromJson(Map<String, dynamic>.from(res as Map));
    _emitIfNewer(next);
    return next;
  }

  Future<BoardMatchState> claimTimeout() async {
    final res = await ApiClient.post('/board-games/$matchId/claim-timeout');
    final next = BoardMatchState.fromJson(Map<String, dynamic>.from(res as Map));
    _emitIfNewer(next);
    return next;
  }

  void dispose() {
    _disposed = true;
    _pingTimer?.cancel();
    _pollTimer?.cancel();
    _sub?.cancel();
    try {
      _channel?.sink.close();
    } catch (_) {}
  }
}
