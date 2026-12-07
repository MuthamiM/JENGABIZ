import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path_provider/path_provider.dart';

class SecureLocalVault {
  SecureLocalVault._();
  static final SecureLocalVault instance = SecureLocalVault._();

  static const _channel = MethodChannel('com.dukaledger.duka_ledger/security');
  static const _fallbackKeyStorageKey = 'jengabiz_local_vault_key_v1';
  static const _aesGcmPrefix = 'aesgcm:v1:';
  static const _hmacCtrPrefix = 'hmacctr:v1:';
  static const _binaryMagic = <int>[0x4A, 0x42, 0x56, 0x31]; // JBV1

  final FlutterSecureStorage _secureStorage = const FlutterSecureStorage();
  Uint8List? _cachedFallbackMasterKey;
  bool _keystoreChannelUnavailable = false;
  bool _permissionChannelUnavailable = false;
  int _writeCounter = 0;

  static bool isSealedString(String raw) =>
      raw.startsWith(_aesGcmPrefix) || raw.startsWith(_hmacCtrPrefix);

  static bool isSealedBytes(List<int> bytes) {
    if (bytes.length < _binaryMagic.length + 48) return false;
    for (var i = 0; i < _binaryMagic.length; i++) {
      if (bytes[i] != _binaryMagic[i]) return false;
    }
    return true;
  }

  @visibleForTesting
  void resetForTesting() {
    _cachedFallbackMasterKey = null;
    _keystoreChannelUnavailable = false;
    _permissionChannelUnavailable = false;
  }

  Future<Uint8List> _loadOrCreateFallbackMasterKey() async {
    final existing = _cachedFallbackMasterKey;
    if (existing != null) return existing;

    String? encoded;
    try {
      encoded = await _secureStorage.read(key: _fallbackKeyStorageKey);
    } on MissingPluginException {
      encoded = null;
    } on PlatformException {
      encoded = null;
    }

    if (encoded != null && encoded.isNotEmpty) {
      try {
        final decoded = base64Decode(encoded);
        if (decoded.length == 32) {
          _cachedFallbackMasterKey = Uint8List.fromList(decoded);
          return _cachedFallbackMasterKey!;
        }
      } catch (_) {}
    }

    final random = Random.secure();
    final generated = Uint8List.fromList(
      List<int>.generate(32, (_) => random.nextInt(256)),
    );
    _cachedFallbackMasterKey = generated;
    try {
      await _secureStorage.write(
        key: _fallbackKeyStorageKey,
        value: base64Encode(generated),
      );
    } on MissingPluginException {
      // Headless unit tests keep the runtime key in memory.
    } on PlatformException {
      // Fall back to the in-memory runtime key when secure storage is locked.
    }
    return generated;
  }

  Future<String> sealString(String plaintext) async {
    if (!_keystoreChannelUnavailable) {
      try {
        final encrypted = await _channel.invokeMethod<String>(
          'encrypt',
          {'plaintext': plaintext},
        );
        if (encrypted != null && encrypted.startsWith(_aesGcmPrefix)) {
          return encrypted;
        }
      } on MissingPluginException {
        _keystoreChannelUnavailable = true;
      } on PlatformException {
        // Fall through to Keystore-backed FlutterSecureStorage HMAC-CTR vault.
      }
    }

    final sealedBytes = await _sealBytesHmacCtr(utf8.encode(plaintext));
    return '$_hmacCtrPrefix${base64UrlEncode(sealedBytes)}';
  }

  /// Decodes a sealed payload or migrates a legacy plaintext payload when
  /// [allowLegacyPlaintext] is true. Tampered sealed payloads always throw.
  Future<String> unsealString(
    String raw, {
    bool allowLegacyPlaintext = false,
  }) async {
    if (raw.startsWith(_aesGcmPrefix)) {
      final decrypted = await _channel.invokeMethod<String>(
        'decrypt',
        {'envelope': raw},
      );
      if (decrypted == null) {
        throw const FormatException('Keystore returned an empty payload.');
      }
      return decrypted;
    }
    if (raw.startsWith(_hmacCtrPrefix)) {
      final packed = base64Url.decode(raw.substring(_hmacCtrPrefix.length));
      final plainBytes = await _unsealBytesHmacCtr(packed);
      return utf8.decode(plainBytes);
    }
    if (!allowLegacyPlaintext) {
      throw const FormatException('Unsealed plaintext rejected.');
    }
    return raw;
  }

  Future<Uint8List> sealBytes(List<int> plaintextBytes) async {
    final sealed = await _sealBytesHmacCtr(plaintextBytes);
    final output = BytesBuilder(copy: false)
      ..add(_binaryMagic)
      ..add(sealed);
    return output.takeBytes();
  }

  Future<Uint8List> unsealBytes(
    List<int> rawBytes, {
    bool allowLegacyPlaintext = false,
  }) async {
    if (isSealedBytes(rawBytes)) {
      return _unsealBytesHmacCtr(
        rawBytes.sublist(_binaryMagic.length),
      );
    }
    if (!allowLegacyPlaintext) {
      throw const FormatException('Unsealed binary payload rejected.');
    }
    return rawBytes is Uint8List ? rawBytes : Uint8List.fromList(rawBytes);
  }

  Future<Uint8List> _sealBytesHmacCtr(List<int> plaintext) async {
    final masterKey = await _loadOrCreateFallbackMasterKey();
    final encKey = Hmac(sha256, masterKey)
        .convert(utf8.encode('jengabiz:vault:enc:v1'))
        .bytes;
    final macKey = Hmac(sha256, masterKey)
        .convert(utf8.encode('jengabiz:vault:mac:v1'))
        .bytes;

    final random = Random.secure();
    final iv = Uint8List.fromList(
      List<int>.generate(16, (_) => random.nextInt(256)),
    );
    final cipherBytes = _applySha256Keystream(encKey, iv, plaintext);
    final macInput = BytesBuilder(copy: false)
      ..add(utf8.encode('v1'))
      ..add(iv)
      ..add(cipherBytes);
    final tag = Hmac(sha256, macKey).convert(macInput.takeBytes()).bytes;

    final out = BytesBuilder(copy: false)
      ..add(iv)
      ..add(tag)
      ..add(cipherBytes);
    return out.takeBytes();
  }

  Future<Uint8List> _unsealBytesHmacCtr(List<int> packed) async {
    if (packed.length < 48) {
      throw const FormatException('Truncated vault payload.');
    }
    final masterKey = await _loadOrCreateFallbackMasterKey();
    final encKey = Hmac(sha256, masterKey)
        .convert(utf8.encode('jengabiz:vault:enc:v1'))
        .bytes;
    final macKey = Hmac(sha256, masterKey)
        .convert(utf8.encode('jengabiz:vault:mac:v1'))
        .bytes;

    final iv = packed.sublist(0, 16);
    final tag = packed.sublist(16, 48);
    final cipherBytes = packed.sublist(48);

    final macInput = BytesBuilder(copy: false)
      ..add(utf8.encode('v1'))
      ..add(iv)
      ..add(cipherBytes);
    final expectedTag =
        Hmac(sha256, macKey).convert(macInput.takeBytes()).bytes;
    if (!_constantTimeBytesEqual(tag, expectedTag)) {
      throw const FormatException('Local vault integrity verification failed.');
    }
    return _applySha256Keystream(encKey, iv, cipherBytes);
  }

  Uint8List _applySha256Keystream(
    List<int> encKey,
    List<int> iv,
    List<int> input,
  ) {
    final output = Uint8List(input.length);
    var offset = 0;
    var counter = 0;
    while (offset < input.length) {
      final counterBytes = Uint8List(4)
        ..[0] = (counter >> 24) & 0xff
        ..[1] = (counter >> 16) & 0xff
        ..[2] = (counter >> 8) & 0xff
        ..[3] = counter & 0xff;
      final blockInput = BytesBuilder(copy: false)
        ..add(iv)
        ..add(counterBytes);
      final keystreamBlock =
          Hmac(sha256, encKey).convert(blockInput.takeBytes()).bytes;
      final take = min(keystreamBlock.length, input.length - offset);
      for (var i = 0; i < take; i++) {
        output[offset + i] = input[offset + i] ^ keystreamBlock[i];
      }
      offset += take;
      counter++;
    }
    return output;
  }

  bool _constantTimeBytesEqual(List<int> a, List<int> b) {
    if (a.length != b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) {
      diff |= a[i] ^ b[i];
    }
    return diff == 0;
  }

  Future<void> enforcePrivatePermissions(FileSystemEntity entity) async {
    if (!_permissionChannelUnavailable) {
      try {
        await _channel.invokeMethod<bool>(
          'enforcePrivatePermissions',
          {'path': entity.path},
        );
        return;
      } on MissingPluginException {
        _permissionChannelUnavailable = true;
      } on PlatformException {
        // Ignore if native permission enforcement is unavailable on this host.
        return;
      }
    }
    if (Platform.isWindows || Platform.environment.containsKey('FLUTTER_TEST')) {
      return;
    }
    try {
      final isDir = entity is Directory;
      final expectedMask = isDir ? 0x1c0 : 0x180; // 0700 / 0600
      final stat = await entity.stat();
      if (stat.type != FileSystemEntityType.notFound &&
          (stat.mode & 0x1ff) == expectedMask) {
        return;
      }
      final mode = isDir ? '700' : '600';
      await Process.run('chmod', [mode, entity.path]);
    } catch (_) {}
  }

  Future<File> sandboxVaultFile(String fileName) async {
    final safeName = fileName.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
    final root = await getApplicationSupportDirectory();
    final vaultDir = Directory('${root.path}/jengabiz_vault');
    if (!await vaultDir.exists()) {
      await vaultDir.create(recursive: true);
    }
    await enforcePrivatePermissions(vaultDir);
    return File('${vaultDir.path}/$safeName');
  }

  Future<void> writeVaultString(String fileName, String plaintext) async {
    final target = await sandboxVaultFile(fileName);
    final sealed = await sealString(plaintext);
    final suffix = ++_writeCounter;
    final tmp = File('${target.path}.tmp_$suffix');
    await tmp.writeAsString(sealed, flush: true);
    await enforcePrivatePermissions(tmp);
    if (await target.exists()) await target.delete();
    final saved = await tmp.rename(target.path);
    await enforcePrivatePermissions(saved);
  }

  Future<String?> readVaultString(String fileName) async {
    final target = await sandboxVaultFile(fileName);
    if (!await target.exists()) return null;
    final raw = await target.readAsString();
    if (raw.trim().isEmpty) return null;
    return unsealString(raw, allowLegacyPlaintext: false);
  }
}
