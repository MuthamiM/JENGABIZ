import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:duka_ledger/services/storage_manager_service.dart';
import 'package:path_provider_platform_interface/path_provider_platform_interface.dart';

class _MockPathProvider extends PathProviderPlatform {
  final Directory tempDir;
  final Directory docDir;
  final Directory supportDir;

  _MockPathProvider({
    required this.tempDir,
    required this.docDir,
    required this.supportDir,
  });

  @override
  Future<String?> getTemporaryPath() async => tempDir.path;

  @override
  Future<String?> getApplicationDocumentsPath() async => docDir.path;

  @override
  Future<String?> getApplicationSupportPath() async => supportDir.path;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;
  late Directory docDir;
  late Directory supportDir;

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('jengabiz_test_temp_');
    docDir = await Directory.systemTemp.createTemp('jengabiz_test_doc_');
    supportDir = await Directory.systemTemp.createTemp('jengabiz_test_support_');
    PathProviderPlatform.instance = _MockPathProvider(
      tempDir: tempDir,
      docDir: docDir,
      supportDir: supportDir,
    );
  });

  tearDown(() async {
    try {
      if (await tempDir.exists()) await tempDir.delete(recursive: true);
      if (await docDir.exists()) await docDir.delete(recursive: true);
      if (await supportDir.exists()) await supportDir.delete(recursive: true);
    } catch (_) {}
  });

  test('StorageManagerService quota limit is set to 5.1 GB', () {
    expect(StorageManagerService.quotaLimitGb, 5.1);
    expect(StorageManagerService.quotaLimitBytes, 5476083302);
  });

  test('StorageUsageBreakdown formats bytes, computes percentage, and detects full state', () {
    const underQuota = StorageUsageBreakdown(
      apkUpdatesBytes: 30 * 1024 * 1024,
      tempCacheBytes: 10 * 1024 * 1024,
      stockImageCacheBytes: 5 * 1024 * 1024,
      protectedDbBytes: 2 * 1024 * 1024,
      cloudStorageUsedBytes: 100 * 1024 * 1024,
    );
    expect(underQuota.safeToClearBytes, 45 * 1024 * 1024);
    expect(underQuota.isFull, isFalse);
    expect(underQuota.percentUsed, greaterThan(0));
    expect(underQuota.formatBytes(5476083302), '5.10 GB');
    expect(underQuota.formatBytes(45 * 1024 * 1024), '45.0 MB');

    const atQuota = StorageUsageBreakdown(
      apkUpdatesBytes: 0,
      tempCacheBytes: 0,
      stockImageCacheBytes: 0,
      protectedDbBytes: 0,
      cloudStorageUsedBytes: 5476083302,
    );
    expect(atQuota.isFull, isTrue);
    expect(atQuota.percentUsed, 100.0);
  });

  test('cleanNonUsefulData cleans temporary APKs and cache while strictly protecting database', () async {
    // 1. Create a dummy APK update file in temp/jengabiz_updates
    final updatesDir = Directory('${tempDir.path}/jengabiz_updates');
    await updatesDir.create(recursive: true);
    final apkFile = File('${updatesDir.path}/jengabiz-update-38.apk');
    await apkFile.writeAsBytes(List.filled(1024 * 100, 1)); // 100 KB

    // 2. Create temporary cache file
    final tmpFile = File('${tempDir.path}/image_picker_123.tmp');
    await tmpFile.writeAsBytes(List.filled(1024 * 50, 2)); // 50 KB

    // 3. Create important database file that must NEVER be deleted
    final dbFile = File('${docDir.path}/duka_ledger.db');
    await dbFile.writeAsBytes(List.filled(1024 * 80, 3)); // 80 KB

    expect(await apkFile.exists(), isTrue);
    expect(await tmpFile.exists(), isTrue);
    expect(await dbFile.exists(), isTrue);

    // 4. Run cleanup
    final result = await StorageManagerService.instance.cleanNonUsefulData();

    expect(result.bytesFreed, greaterThanOrEqualTo(1024 * 150));
    expect(result.filesRemoved, greaterThanOrEqualTo(2));
    expect(await apkFile.exists(), isFalse, reason: 'APK installer must be removed');
    expect(await tmpFile.exists(), isFalse, reason: 'Temp picker file must be removed');
    expect(await dbFile.exists(), isTrue, reason: 'Database file must be protected and never deleted');
  });
}
