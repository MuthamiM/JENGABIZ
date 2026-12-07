import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

class RuntimeSecurityStatus {
  const RuntimeSecurityStatus({
    this.isRooted = false,
    this.isDebuggerAttached = false,
    this.isDebuggableApp = false,
    this.reasons = const <String>[],
  });

  final bool isRooted;
  final bool isDebuggerAttached;
  final bool isDebuggableApp;
  final List<String> reasons;

  bool get hasCompromiseWarning => isRooted || isDebuggerAttached;

  String get summaryMessage {
    if (isRooted && isDebuggerAttached) {
      return 'Device integrity alert: rooted environment and active debugger detected. Local encryption remains enabled.';
    }
    if (isRooted) {
      return 'Device integrity alert: rooted OS detected. Sensitive JengaBiz records remain encrypted in Android Keystore.';
    }
    if (isDebuggerAttached) {
      return 'Security alert: active debugger attachment detected during session.';
    }
    return 'Device security checks passed.';
  }
}

class SecurityGuardService {
  SecurityGuardService._();
  static final SecurityGuardService instance = SecurityGuardService._();

  static const _channel = MethodChannel('com.dukaledger.duka_ledger/security');

  final ValueNotifier<RuntimeSecurityStatus> status =
      ValueNotifier<RuntimeSecurityStatus>(const RuntimeSecurityStatus());

  bool _checked = false;

  Future<RuntimeSecurityStatus> ensureChecked({bool forceRefresh = false}) async {
    if (_checked && !forceRefresh) return status.value;
    _checked = true;
    try {
      final raw = await _channel.invokeMapMethod<String, dynamic>(
        'getSecurityStatus',
      );
      if (raw != null) {
        final rawReasons = raw['reasons'];
        final parsed = RuntimeSecurityStatus(
          isRooted: raw['isRooted'] == true,
          isDebuggerAttached: raw['isDebuggerAttached'] == true,
          isDebuggableApp: raw['isDebuggableApp'] == true,
          reasons: rawReasons is List
              ? rawReasons.whereType<String>().toList(growable: false)
              : const <String>[],
        );
        status.value = parsed;
        return parsed;
      }
    } on MissingPluginException {
      // Headless widget/unit tests run without native Android platform channels.
    } on PlatformException {
      // Leave default clean status if native check is unavailable.
    }
    return status.value;
  }

  @visibleForTesting
  void setStatusForTesting(RuntimeSecurityStatus nextStatus) {
    _checked = true;
    status.value = nextStatus;
  }
}
