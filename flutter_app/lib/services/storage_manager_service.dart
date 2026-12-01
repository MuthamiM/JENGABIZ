import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import 'api_service.dart';
import 'stock_image_cache_service.dart';

class StorageUsageBreakdown {
  final int apkUpdatesBytes;
  final int tempCacheBytes;
  final int stockImageCacheBytes;
  final int protectedDbBytes;
  final int cloudStorageUsedBytes;

  const StorageUsageBreakdown({
    required this.apkUpdatesBytes,
    required this.tempCacheBytes,
    required this.stockImageCacheBytes,
    required this.protectedDbBytes,
    required this.cloudStorageUsedBytes,
  });

  /// Total local disc usage that can be safely cleared
  int get safeToClearBytes =>
      apkUpdatesBytes + tempCacheBytes + stockImageCacheBytes;

  /// Total local storage used by the app
  int get totalLocalBytes => safeToClearBytes + protectedDbBytes;

  /// Total combined storage against the 5.1 GB user quota
  int get totalQuotaUsedBytes =>
      cloudStorageUsedBytes > totalLocalBytes
          ? cloudStorageUsedBytes
          : totalLocalBytes;

  double get percentUsed =>
      (totalQuotaUsedBytes / StorageManagerService.quotaLimitBytes * 100)
          .clamp(0.0, 100.0);

  bool get isFull =>
      totalQuotaUsedBytes >= StorageManagerService.quotaLimitBytes;

  String formatBytes(int bytes) {
    if (bytes >= 1024 * 1024 * 1024) {
      return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
    }
    if (bytes >= 1024 * 1024) {
      return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    }
    if (bytes >= 1024) {
      return '${(bytes / 1024).toStringAsFixed(0)} KB';
    }
    return '$bytes B';
  }
}

class StorageCleanupSummary {
  final int bytesFreed;
  final int filesRemoved;
  final bool isStorageFull;
  final String protectedMessage;

  const StorageCleanupSummary({
    required this.bytesFreed,
    required this.filesRemoved,
    required this.isStorageFull,
    this.protectedMessage =
        'Sales records, customer accounts, and stock database were safely kept.',
  });

  String get formattedFreed {
    if (bytesFreed >= 1024 * 1024) {
      return '${(bytesFreed / (1024 * 1024)).toStringAsFixed(1)} MB';
    }
    if (bytesFreed >= 1024) {
      return '${(bytesFreed / 1024).toStringAsFixed(0)} KB';
    }
    return '$bytesFreed B';
  }
}

class StorageManagerService {
  StorageManagerService._();

  static final StorageManagerService instance = StorageManagerService._();

  /// 5.1 GB storage quota per user (5,476,083,302 bytes)
  static const int quotaLimitBytes = 5476083302;
  static const double quotaLimitGb = 5.1;

  final ValueNotifier<bool> isStorageFull = ValueNotifier<bool>(false);

  Future<int> _calculateDirSize(Directory dir,
      {bool Function(FileSystemEntity)? filter}) async {
    if (!await dir.exists()) return 0;
    var total = 0;
    try {
      await for (final entity
          in dir.list(recursive: true, followLinks: false)) {
        if (entity is File) {
          if (filter == null || filter(entity)) {
            try {
              total += await entity.length();
            } catch (_) {}
          }
        }
      }
    } catch (_) {}
    return total;
  }

  /// Measures disk and cloud storage usage breakdown.
  Future<StorageUsageBreakdown> getUsageBreakdown() async {
    var apkBytes = 0;
    var tempBytes = 0;
    var stockImageBytes = 0;
    var dbBytes = 0;
    var cloudBytes = 0;

    try {
      final tempDir = await getTemporaryDirectory();
      final updatesDir = Directory('${tempDir.path}/jengabiz_updates');
      apkBytes = await _calculateDirSize(updatesDir);

      tempBytes = await _calculateDirSize(
        tempDir,
        filter: (e) =>
            !e.path.contains('/jengabiz_updates/') && !e.path.endsWith('.db'),
      );
    } catch (_) {}

    try {
      final supportDir = await getApplicationSupportDirectory();
      final stockImagesDir = Directory('${supportDir.path}/stock-images');
      stockImageBytes = await _calculateDirSize(stockImagesDir);
    } catch (_) {}

    try {
      final docDir = await getApplicationDocumentsDirectory();
      dbBytes = await _calculateDirSize(
        docDir,
        filter: (e) =>
            e.path.endsWith('.db') ||
            e.path.endsWith('.sqlite') ||
            e.path.contains('jengabiz_inventory.json'),
      );
    } catch (_) {}

    try {
      final cloudData = await JengaApiService.instance.fetchStorageUsage();
      if (cloudData != null && cloudData['usedBytes'] is num) {
        cloudBytes = (cloudData['usedBytes'] as num).toInt();
      }
    } catch (_) {}

    final breakdown = StorageUsageBreakdown(
      apkUpdatesBytes: apkBytes,
      tempCacheBytes: tempBytes,
      stockImageCacheBytes: stockImageBytes,
      protectedDbBytes: dbBytes,
      cloudStorageUsedBytes: cloudBytes,
    );

    isStorageFull.value = breakdown.isFull;
    return breakdown;
  }

  /// Cleans non-useful application cache (APKs, temporary exports, stale thumbnails)
  /// WITHOUT affecting important database and sales data.
  Future<StorageCleanupSummary> cleanNonUsefulData({
    bool preserveRecentStockImages = true,
  }) async {
    var bytesFreed = 0;
    var filesRemoved = 0;

    // 1. Remove downloaded APK update packages (large 29MB+ installer files)
    try {
      final tempDir = await getTemporaryDirectory();
      final updatesDir = Directory('${tempDir.path}/jengabiz_updates');
      if (await updatesDir.exists()) {
        await for (final entity in updatesDir.list()) {
          if (entity is File && entity.path.endsWith('.apk')) {
            try {
              final len = await entity.length();
              await entity.delete();
              bytesFreed += len;
              filesRemoved++;
            } catch (_) {}
          }
        }
      }
    } catch (_) {}

    // 2. Remove temporary image picker artifacts and PDF exports in temp directory
    try {
      final tempDir = await getTemporaryDirectory();
      if (await tempDir.exists()) {
        await for (final entity in tempDir.list()) {
          if (entity is File) {
            final name = entity.path.toLowerCase();
            final isSafeToClean = name.endsWith('.tmp') ||
                name.contains('image_picker') ||
                name.endsWith('.pdf') ||
                name.contains('scaled_');
            if (isSafeToClean) {
              try {
                final len = await entity.length();
                await entity.delete();
                bytesFreed += len;
                filesRemoved++;
              } catch (_) {}
            }
          }
        }
      }
    } catch (_) {}

    // 3. Clear memory cache for images
    StockImageCacheService.instance.clearMemory();

    // 4. Prune unreferenced or old stock image disk cache if space is critical
    if (!preserveRecentStockImages) {
      try {
        final supportDir = await getApplicationSupportDirectory();
        final stockImagesDir = Directory('${supportDir.path}/stock-images');
        if (await stockImagesDir.exists()) {
          await for (final entity in stockImagesDir.list()) {
            if (entity is File && entity.path.endsWith('.img')) {
              try {
                final len = await entity.length();
                await entity.delete();
                bytesFreed += len;
                filesRemoved++;
              } catch (_) {}
            }
          }
        }
      } catch (_) {}
    }

    final newBreakdown = await getUsageBreakdown();
    return StorageCleanupSummary(
      bytesFreed: bytesFreed,
      filesRemoved: filesRemoved,
      isStorageFull: newBreakdown.isFull,
    );
  }
}
