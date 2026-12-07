import 'dart:convert';
import 'dart:io';

import 'package:duka_ledger/services/db_service.dart';
import 'package:duka_ledger/services/inventory_pdf_export_service.dart';
import 'package:duka_ledger/services/stock_image_cache_service.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;

Uint8List _solidColorPng(int r, int g, int b, {int width = 12, int height = 12}) {
  final image = img.Image(width: width, height: height);
  img.fill(image, color: img.ColorRgb8(r, g, b));
  return Uint8List.fromList(img.encodePng(image));
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('exports strictly black-and-white PDF with embedded product images',
      () async {
    final supportDir = Directory.systemTemp.createTempSync('jengabiz-pdf-');
    addTearDown(() {
      if (supportDir.existsSync()) supportDir.deleteSync(recursive: true);
    });
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/path_provider'),
      (call) async => supportDir.path,
    );
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
        const MethodChannel('plugins.flutter.io/path_provider'),
        null,
      );
    });

    const ownerId = 'usr_pdf_owner';
    final redPng = _solidColorPng(220, 40, 30);
    final greenPng = _solidColorPng(30, 180, 60);
    final bluePng = _solidColorPng(30, 107, 255);

    // Seed one cached stock-image:<id> product photo on disk.
    await StockImageCacheService.instance.saveImage(ownerId, 'it_cached', greenPng);

    // Sanity check grayscale helper converts RGB colors into monochrome pixels.
    final grayThumb = InventoryPdfExportService.toGrayscaleBytes(
      redPng,
      maxSize: 48,
      cropSquare: true,
    );
    expect(grayThumb, isNotNull);
    final decodedGray = img.decodeImage(grayThumb!);
    expect(decodedGray, isNotNull);
    expect(decodedGray!.width, 48);
    expect(decodedGray.height, 48);
    for (final pixel in decodedGray) {
      expect(pixel.r.round(), pixel.g.round());
      expect(pixel.g.round(), pixel.b.round());
    }

    var remoteFetchCount = 0;
    final items = [
      StockItem(
        id: 'it_data',
        name: 'Maize Flour 2kg',
        category: 'Food & Staples',
        price: 210,
        costPrice: 170,
        stockRemaining: 12,
        unitsSold: 4,
        sku: 'SKU-001',
        imageUrl: 'data:image/png;base64,${base64Encode(redPng)}',
      ),
      StockItem(
        id: 'it_cached',
        name: 'Cooking Oil 1L',
        category: 'Food & Staples',
        price: 380,
        costPrice: 310,
        stockRemaining: 8,
        unitsSold: 6,
        sku: 'SKU-002',
        imageUrl: 'stock-image:it_cached',
      ),
      StockItem(
        id: 'it_remote_1',
        name: 'Sugar 1kg',
        category: 'Food & Staples',
        price: 190,
        costPrice: 155,
        stockRemaining: 15,
        unitsSold: 2,
        sku: 'SKU-003',
        imageUrl: 'https://example.com/shared.png',
      ),
      StockItem(
        id: 'it_remote_2',
        name: 'Tea Leaves',
        category: 'Beverages',
        price: 120,
        costPrice: 90,
        stockRemaining: 5,
        unitsSold: 3,
        sku: 'SKU-004',
        imageUrl: 'https://example.com/shared.png',
      ),
      StockItem(
        id: 'it_empty',
        name: 'Salt 500g',
        category: 'Food & Staples',
        price: 50,
        costPrice: 35,
        stockRemaining: 20,
        unitsSold: 10,
        sku: 'SKU-005',
        imageUrl: '',
      ),
    ];

    final pdfBytes = await InventoryPdfExportService.buildInventoryPdfBytes(
      items: items,
      shopName: 'Monochrome Duka',
      revenue: 4340,
      cost: 3420,
      unitsSold: 25,
      ownerId: ownerId,
      httpImageFetcher: (url) async {
        remoteFetchCount++;
        expect(url, 'https://example.com/shared.png');
        return bluePng;
      },
      createdAt: DateTime(2026, 11, 25),
      compress: false,
    );

    expect(utf8.decode(pdfBytes.sublist(0, 5)), '%PDF-');
    // Remote image URL shared by two items should only be fetched once.
    expect(remoteFetchCount, 1);

    // Check embedded images (logo + 3 distinct resolved product images = 4 XObjects).
    final pdfLatin1 = latin1.decode(pdfBytes);
    final extractedText = RegExp(r'\(([^()\\]*)\)')
        .allMatches(pdfLatin1)
        .map((m) => m.group(1)!)
        .join();
    final imageXObjects = RegExp(r'/Subtype\s*/Image\b').allMatches(pdfLatin1);
    expect(imageXObjects.length, greaterThanOrEqualTo(4));
    expect(extractedText.contains('MonochromeDuka'), isTrue);
    expect(extractedText.contains('MaizeFlour2kg'), isTrue);
    expect(extractedText.contains('Nophoto'), isTrue);
    expect(extractedText.contains('shared.png'), isFalse);

    // Verify all explicit RGB stroke/fill color operators are strictly neutral gray (r == g == b).
    final rgbOps = RegExp(
      r'(?:^|\s)(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(rg|RG)\b',
    ).allMatches(pdfLatin1).toList();
    expect(rgbOps, isNotEmpty);
    for (final match in rgbOps) {
      final r = double.parse(match.group(1)!);
      final g = double.parse(match.group(2)!);
      final b = double.parse(match.group(3)!);
      expect((r - g).abs(), lessThan(1e-4));
      expect((g - b).abs(), lessThan(1e-4));
    }
  });

  test('sanitizes Unicode text, handles large catalogs, and shares stock/analytics PDFs',
      () async {
    addTearDown(() {
      InventoryPdfExportService.debugShareOverride = null;
    });

    expect(
      InventoryPdfExportService.sanitizePdfText(
        '“Jenga’s — Store” 🚀  Tea\u00A0Bags • Extra',
      ),
      '"Jenga\'s - Store" Tea Bags * Extra',
    );

    final manyItems = List<StockItem>.generate(
      220,
      (i) => StockItem(
        id: 'it_${i.toString().padLeft(3, '0')}',
        name: 'Product #${i + 1} — Grade “A” 😊',
        category: 'General',
        price: 150 + i.toDouble(),
        costPrice: 100 + i.toDouble(),
        stockRemaining: 10,
        unitsSold: 3,
        sku: 'SKU-$i',
        imageUrl: 'https://example.com/missing-$i.png',
      ),
    );

    String? capturedFilename;
    String? capturedSubject;
    String? capturedText;
    Uint8List? capturedBytes;

    InventoryPdfExportService.debugShareOverride =
        (bytes, filename, subject, text) async {
      capturedBytes = bytes;
      capturedFilename = filename;
      capturedSubject = subject;
      capturedText = text;
    };

    await InventoryPdfExportService.shareInventory(
      items: manyItems,
      shopName: 'ProyectTec — Nairobi 🚀',
      revenue: 55000,
      cost: 32000,
      unitsSold: 660,
      httpImageFetcher: (_) async => throw Exception('offline'),
      reportTitle: 'ANALYTICS REPORT',
      periodLabel: 'Last 7 Days',
    );

    expect(capturedBytes, isNotNull);
    expect(utf8.decode(capturedBytes!.sublist(0, 5)), '%PDF-');
    expect(capturedFilename, matches(RegExp(r'^jengabiz-analytics-\d{8}\.pdf$')));
    expect(capturedSubject, contains('ProyectTec - Nairobi'));
    expect(capturedSubject, contains('ANALYTICS REPORT'));
    expect(capturedText, contains('Last 7 Days'));
    expect(capturedText, contains('220 products'));

    await InventoryPdfExportService.shareInventory(
      items: const [],
      shopName: '',
      revenue: 0,
      cost: 0,
      unitsSold: 0,
    );

    expect(capturedBytes, isNotNull);
    expect(utf8.decode(capturedBytes!.sublist(0, 5)), '%PDF-');
    expect(capturedFilename, matches(RegExp(r'^jengabiz-stock-\d{8}\.pdf$')));
    expect(capturedText, contains('0 products'));
  });

  test('caches decoded thumbnails across exports and bounds slow remote image fetches',
      () async {
    InventoryPdfExportService.clearMemoryCaches();
    addTearDown(InventoryPdfExportService.clearMemoryCaches);

    final samplePng = _solidColorPng(45, 90, 180);
    var fetchCalls = 0;
    final cachedItems = [
      StockItem(
        id: 'fast_cached',
        name: 'Fast Milk 500ml',
        category: 'Dairy',
        price: 70,
        costPrice: 55,
        stockRemaining: 30,
        unitsSold: 12,
        sku: 'MILK-1',
        imageUrl: 'https://example.com/cached-thumb.png',
      ),
    ];

    await InventoryPdfExportService.buildInventoryPdfBytes(
      items: cachedItems,
      shopName: 'Fast Shop',
      revenue: 840,
      cost: 660,
      unitsSold: 12,
      ownerId: 'owner_fast_cache',
      httpImageFetcher: (_) async {
        fetchCalls++;
        return samplePng;
      },
    );
    expect(fetchCalls, 1);

    // Second export with same owner & image URL must hit memory cache without refetching.
    await InventoryPdfExportService.buildInventoryPdfBytes(
      items: cachedItems,
      shopName: 'Fast Shop',
      revenue: 840,
      cost: 660,
      unitsSold: 12,
      ownerId: 'owner_fast_cache',
      httpImageFetcher: (_) async {
        fetchCalls++;
        return samplePng;
      },
    );
    expect(fetchCalls, 1);

    // Uncached slow remote images must be bounded by the global deadline (~2.5s).
    final slowItems = List<StockItem>.generate(
      12,
      (i) => StockItem(
        id: 'slow_$i',
        name: 'Slow Item $i',
        category: 'General',
        price: 100,
        costPrice: 80,
        stockRemaining: 5,
        unitsSold: 1,
        sku: 'SLW-$i',
        imageUrl: 'https://example.com/slow-$i.png',
      ),
    );
    final stopwatch = Stopwatch()..start();
    final slowBytes = await InventoryPdfExportService.buildInventoryPdfBytes(
      items: slowItems,
      shopName: 'Timeout Bounded Shop',
      revenue: 1200,
      cost: 960,
      unitsSold: 12,
      ownerId: 'owner_timeout_test',
      httpImageFetcher: (_) async {
        await Future<void>.delayed(const Duration(seconds: 10));
        return samplePng;
      },
    );
    stopwatch.stop();

    expect(utf8.decode(slowBytes.sublist(0, 5)), '%PDF-');
    expect(stopwatch.elapsedMilliseconds, lessThan(4500));
  });
}
