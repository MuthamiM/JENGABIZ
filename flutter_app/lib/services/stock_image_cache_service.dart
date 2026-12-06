import 'dart:collection';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import 'secure_local_vault.dart';

class StockImageCacheService {
  StockImageCacheService._();

  static final instance = StockImageCacheService._();
  static const int _maxMemoryEntries = 256;
  static const int _maxDiskImageBytes = 2 * 1024 * 1024;

  final LinkedHashMap<String, Uint8List> _memory =
      LinkedHashMap<String, Uint8List>();
  final Map<String, Future<File>> _inflightWrites = {};
  final Map<String, Future<Uint8List?>> _inflightEnsure = {};
  final ValueNotifier<int> revision = ValueNotifier<int>(0);
  int _writeCounter = 0;
  String? _cachedImagesDirPath;

  static String? detectMimeType(List<int> bytes) {
    if (bytes.length >= 3 &&
        bytes[0] == 0xFF &&
        bytes[1] == 0xD8 &&
        bytes[2] == 0xFF) {
      return 'image/jpeg';
    }
    if (bytes.length >= 8 &&
        bytes[0] == 0x89 &&
        bytes[1] == 0x50 &&
        bytes[2] == 0x4E &&
        bytes[3] == 0x47 &&
        bytes[4] == 0x0D &&
        bytes[5] == 0x0A &&
        bytes[6] == 0x1A &&
        bytes[7] == 0x0A) {
      return 'image/png';
    }
    if (bytes.length >= 12 &&
        bytes[0] == 0x52 &&
        bytes[1] == 0x49 &&
        bytes[2] == 0x46 &&
        bytes[3] == 0x46 &&
        bytes[8] == 0x57 &&
        bytes[9] == 0x45 &&
        bytes[10] == 0x42 &&
        bytes[11] == 0x50) {
      return 'image/webp';
    }
    return null;
  }

  static bool isSupportedImageBytes(List<int> bytes) {
    if (detectMimeType(bytes) != null) return true;
    // Allow GIF for external remote URLs.
    return bytes.length >= 6 &&
        bytes[0] == 0x47 &&
        bytes[1] == 0x49 &&
        bytes[2] == 0x46 &&
        bytes[3] == 0x38 &&
        (bytes[4] == 0x37 || bytes[4] == 0x39) &&
        bytes[5] == 0x61;
  }

  static String? itemKeyForUrl(String imageUrl) {
    if (imageUrl.startsWith('stock-image:')) {
      final id = imageUrl.substring('stock-image:'.length);
      return RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(id) ? id : null;
    }
    if (imageUrl.startsWith('http://') || imageUrl.startsWith('https://')) {
      final digest = sha256.convert(utf8.encode(imageUrl)).toString();
      return 'url_${digest.substring(0, 40)}';
    }
    return null;
  }

  String _cacheKey(String ownerId, String itemId) =>
      ownerId.trim().isEmpty ? itemId : '${ownerId.trim()}:$itemId';

  Uint8List? peekMemory(String ownerId, String itemId) {
    final key = _cacheKey(ownerId, itemId);
    final hit = _memory.remove(key);
    if (hit != null) {
      _memory[key] = hit;
      return hit;
    }
    if (ownerId.trim().isNotEmpty) {
      final fallback = _memory.remove(itemId);
      if (fallback != null) {
        _memory[itemId] = fallback;
        return fallback;
      }
    }
    return null;
  }

  void _remember(String ownerId, String itemId, Uint8List bytes) {
    if (bytes.isEmpty || bytes.length > _maxDiskImageBytes) return;
    final key = _cacheKey(ownerId, itemId);
    _memory.remove(key);
    _memory[key] = bytes;
    if (ownerId.trim().isNotEmpty) {
      _memory.remove(itemId);
      _memory[itemId] = bytes;
    }
    while (_memory.length > _maxMemoryEntries) {
      _memory.remove(_memory.keys.first);
    }
  }

  void clearMemory() {
    _memory.clear();
  }

  @visibleForTesting
  void resetDirectoryCacheForTesting() {
    _cachedImagesDirPath = null;
  }

  Future<String> _imagesDirPath() async {
    var imagesDirPath = _cachedImagesDirPath;
    if (imagesDirPath == null) {
      final directory = await getApplicationSupportDirectory();
      imagesDirPath = '${directory.path}/stock-images';
      final imageDirectory = Directory(imagesDirPath);
      if (!await imageDirectory.exists()) {
        await imageDirectory.create(recursive: true);
      }
      await SecureLocalVault.instance
          .enforcePrivatePermissions(imageDirectory)
          .catchError((_) {});
      _cachedImagesDirPath = imagesDirPath;
    }
    return imagesDirPath;
  }

  String _safeItemSlug(String itemId) {
    final cleaned = itemId.trim().replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
    if (cleaned.isNotEmpty && cleaned.length <= 96) return cleaned;
    return sha256.convert(utf8.encode(itemId)).toString();
  }

  Future<File> _standaloneFileFor(
    String ownerId,
    String itemId, {
    bool createDir = false,
  }) async {
    final imagesDirPath = await _imagesDirPath();
    final safeItem = _safeItemSlug(itemId);
    final trimmedOwner = ownerId.trim();
    if (trimmedOwner.isEmpty) {
      final itemsDir = Directory('$imagesDirPath/items');
      if (createDir && !await itemsDir.exists()) {
        await itemsDir.create(recursive: true);
        await SecureLocalVault.instance
            .enforcePrivatePermissions(itemsDir)
            .catchError((_) {});
      }
      return File('${itemsDir.path}/$safeItem.img');
    }
    final ownerHash =
        sha256.convert(utf8.encode(trimmedOwner)).toString().substring(0, 24);
    final ownerDir = Directory('$imagesDirPath/owners/$ownerHash');
    if (createDir && !await ownerDir.exists()) {
      await ownerDir.create(recursive: true);
      await SecureLocalVault.instance
          .enforcePrivatePermissions(ownerDir)
          .catchError((_) {});
    }
    return File('${ownerDir.path}/$safeItem.img');
  }

  Future<File> _fileFor(String ownerId, String itemId) async {
    final imagesDirPath = await _imagesDirPath();
    final key =
        sha256.convert(utf8.encode(_cacheKey(ownerId, itemId))).toString();
    return File('$imagesDirPath/$key.img');
  }

  Future<File?> _readValidFile(
    String memoryKey,
    String ownerId,
    String itemId,
  ) async {
    try {
      final candidates = <File>[
        await _standaloneFileFor(ownerId, itemId),
        await _fileFor(ownerId, itemId),
      ];
      for (final file in candidates) {
        if (!await file.exists()) continue;
        final bytes = await file.readAsBytes();
        if (bytes.isNotEmpty &&
            bytes.length <= _maxDiskImageBytes &&
            isSupportedImageBytes(bytes)) {
          if (!_memory.containsKey(memoryKey)) {
            _remember(ownerId, itemId, bytes);
          }
          return file;
        }
        await file.delete();
      }
    } catch (_) {}
    return null;
  }

  Future<File?> getImage(String ownerId, String itemId) async {
    final primary = await _readValidFile(
      _cacheKey(ownerId, itemId),
      ownerId,
      itemId,
    );
    if (primary != null) return primary;

    // Fallback: check item-only cache for offline and cross-account access
    if (ownerId.trim().isNotEmpty) {
      return _readValidFile(itemId, '', itemId);
    }
    return null;
  }

  Future<File> _writeAtomically(File target, Uint8List data) {
    final key = target.path;
    final previous = _inflightWrites[key];
    Future<File> run() async {
      if (previous != null) {
        try {
          await previous;
        } catch (_) {}
      }
      final suffix = ++_writeCounter;
      final temporary = File('${target.path}.tmp_$suffix');
      try {
        await temporary.writeAsBytes(data, flush: true);
        if (await target.exists()) await target.delete();
        final saved = await temporary.rename(target.path);
        await SecureLocalVault.instance
            .enforcePrivatePermissions(saved)
            .catchError((_) {});
        return saved;
      } catch (_) {
        try {
          if (await temporary.exists()) await temporary.delete();
        } catch (_) {}
        rethrow;
      }
    }

    late final Future<File> tracked;
    tracked = run().whenComplete(() {
      if (_inflightWrites[key] == tracked) {
        _inflightWrites.remove(key);
      }
    });
    _inflightWrites[key] = tracked;
    return tracked;
  }

  Future<File> saveImage(String ownerId, String itemId, List<int> bytes) async {
    final data = bytes is Uint8List ? bytes : Uint8List.fromList(bytes);
    _remember(ownerId, itemId, data);
    // Store each stock item image in its own standalone file per owner & item.
    final standalone =
        await _standaloneFileFor(ownerId, itemId, createDir: true);
    final savedFile = await _writeAtomically(standalone, data);

    // Also persist to standalone item-only cache so offline mode always works.
    if (ownerId.trim().isNotEmpty) {
      try {
        final genericStandalone =
            await _standaloneFileFor('', itemId, createDir: true);
        await _writeAtomically(genericStandalone, data);
      } catch (_) {}
    }
    revision.value++;
    return savedFile;
  }

  Future<void> removeImage(String ownerId, String itemId) async {
    _memory.remove(_cacheKey(ownerId, itemId));
    _memory.remove(itemId);
    for (final file in <File>[
      await _standaloneFileFor(ownerId, itemId),
      await _fileFor(ownerId, itemId),
      if (ownerId.trim().isNotEmpty) await _standaloneFileFor('', itemId),
      if (ownerId.trim().isNotEmpty) await _fileFor('', itemId),
    ]) {
      if (await file.exists()) await file.delete();
    }
    revision.value++;
  }

  Future<Uint8List?> ensureCached({
    required String ownerId,
    required String itemId,
    required Future<Uint8List?> Function() fetcher,
    bool forceRefresh = false,
  }) {
    if (!forceRefresh) {
      final mem = peekMemory(ownerId, itemId);
      if (mem != null) return Future<Uint8List?>.value(mem);
    }

    final key = _cacheKey(ownerId, itemId);
    final existing = _inflightEnsure[key];
    if (existing != null) return existing;

    final future = _runEnsureCached(
      key: key,
      ownerId: ownerId,
      itemId: itemId,
      fetcher: fetcher,
      forceRefresh: forceRefresh,
    );
    _inflightEnsure[key] = future;
    return future;
  }

  Future<Uint8List?> _runEnsureCached({
    required String key,
    required String ownerId,
    required String itemId,
    required Future<Uint8List?> Function() fetcher,
    bool forceRefresh = false,
  }) async {
    try {
      if (!forceRefresh) {
        final file = await getImage(ownerId, itemId);
        if (file != null) {
          try {
            final bytes = await file.readAsBytes();
            if (bytes.isNotEmpty) {
              _remember(ownerId, itemId, bytes);
              return bytes;
            }
          } catch (_) {}
        }
      }
      final remoteBytes = await fetcher();
      if (remoteBytes != null &&
          remoteBytes.isNotEmpty &&
          isSupportedImageBytes(remoteBytes)) {
        _remember(ownerId, itemId, remoteBytes);
        try {
          await saveImage(ownerId, itemId, remoteBytes);
        } catch (_) {
          // Keep downloaded image available in memory even if disk write fails.
          revision.value++;
        }
        return remoteBytes;
      }
      return null;
    } catch (_) {
      return null;
    } finally {
      _inflightEnsure.remove(key);
    }
  }
}
