import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:flutter/services.dart' show rootBundle;
import 'package:image/image.dart' as img;
import 'package:path_provider/path_provider.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'package:share_plus/share_plus.dart';

import 'api_service.dart';
import 'db_service.dart';
import 'stock_image_cache_service.dart';

typedef PdfHttpImageFetcher = Future<Uint8List?> Function(String url);
typedef PdfShareDelegate = Future<void> Function(
  Uint8List bytes,
  String filename,
  String? subject,
  String? text,
);

/// Raw monochrome RGBA pixel buffer that can cross isolate boundaries cleanly
/// and feed [pw.RawImage] directly without PNG re-encoding or re-decoding.
class _GrayscaleRaster {
  const _GrayscaleRaster({
    required this.bytes,
    required this.width,
    required this.height,
  });

  final Uint8List bytes;
  final int width;
  final int height;
}

class _PdfItemSnapshot {
  const _PdfItemSnapshot({
    required this.id,
    required this.name,
    required this.category,
    required this.sku,
    required this.costPrice,
    required this.price,
    required this.stockRemaining,
    required this.unitsSold,
    required this.reorderLevel,
    required this.isLowOrOut,
    required this.imageKey,
  });

  final String id;
  final String name;
  final String category;
  final String sku;
  final double costPrice;
  final double price;
  final int stockRemaining;
  final int unitsSold;
  final int reorderLevel;
  final bool isLowOrOut;
  final String imageKey;
}

class _PdfBuildPayload {
  const _PdfBuildPayload({
    required this.items,
    required this.shopName,
    required this.reportTitle,
    required this.periodLabel,
    required this.revenue,
    required this.cost,
    required this.unitsSold,
    required this.createdAtMs,
    required this.compress,
    required this.logo,
    required this.itemImages,
  });

  final List<_PdfItemSnapshot> items;
  final String shopName;
  final String reportTitle;
  final String periodLabel;
  final double revenue;
  final double cost;
  final int unitsSold;
  final int createdAtMs;
  final bool compress;
  final _GrayscaleRaster? logo;
  final Map<String, _GrayscaleRaster?> itemImages;
}

class InventoryPdfExportService {
  InventoryPdfExportService._();

  static const int _maxRemoteImageBytes = 4 * 1024 * 1024;
  static const int _maxConcurrentImageLoads = 10;
  static const Duration _remoteImageTimeout = Duration(seconds: 2);
  static const Duration _totalRemoteImageBudget = Duration(milliseconds: 2500);
  static const int _maxReportPages = 250;
  static const int _thumbnailMaxSize = 72;
  static const int _maxMemoryCachedThumbnails = 150;

  @visibleForTesting
  static PdfShareDelegate? debugShareOverride;

  static _GrayscaleRaster? _cachedLogoRaster;
  static final LinkedHashMap<String, _GrayscaleRaster> _thumbnailCache =
      LinkedHashMap<String, _GrayscaleRaster>();

  @visibleForTesting
  static void clearMemoryCaches() {
    _cachedLogoRaster = null;
    _thumbnailCache.clear();
  }

  /// Normalizes punctuation and strips unsupported non-Latin-1 codepoints so
  /// PDF Type1 fonts (Helvetica / Helvetica-Bold) render cleanly without errors.
  @visibleForTesting
  static String sanitizePdfText(String input, {int? maxLength}) {
    if (input.isEmpty) return '';
    final buffer = StringBuffer();
    for (final rune in input.runes) {
      switch (rune) {
        case 0x00A0:
        case 0x202F:
          buffer.write(' ');
          break;
        case 0x2018:
        case 0x2019:
        case 0x201A:
        case 0x2032:
          buffer.write("'");
          break;
        case 0x201C:
        case 0x201D:
        case 0x201E:
        case 0x2033:
          buffer.write('"');
          break;
        case 0x2013:
        case 0x2014:
        case 0x2212:
          buffer.write('-');
          break;
        case 0x2022:
        case 0x2023:
          buffer.write('*');
          break;
        case 0x2026:
          buffer.write('...');
          break;
        case 0x00D7:
          buffer.write('x');
          break;
        default:
          if (rune == 0x000A || rune == 0x000D || rune == 0x0009) {
            buffer.writeCharCode(rune);
          } else if (rune >= 0x20 && rune <= 0x7E) {
            buffer.writeCharCode(rune);
          } else if (rune >= 0xA1 && rune <= 0xFF) {
            buffer.writeCharCode(rune);
          } else if (rune > 0xFF) {
            continue;
          }
      }
    }
    var normalized =
        buffer.toString().replaceAll(RegExp(r'[ \t]{2,}'), ' ').trim();
    if (maxLength != null && maxLength > 3 && normalized.length > maxLength) {
      normalized = '${normalized.substring(0, maxLength - 3)}...';
    }
    return normalized;
  }

  static Future<_GrayscaleRaster?> _loadMonochromeLogoRaster() async {
    final cached = _cachedLogoRaster;
    if (cached != null) return cached;
    try {
      final logoRaw = (await rootBundle.load('assets/jengabiz_mark.png'))
          .buffer
          .asUint8List();
      final raster = await _decodeGrayscaleRasterFast(
        logoRaw,
        maxSize: 96,
        cropSquare: false,
        preserveAlpha: true,
      );
      if (raster != null) {
        _cachedLogoRaster = raster;
      }
      return raster;
    } catch (_) {
      return null;
    }
  }

  static Future<T> _runBackground<T>(FutureOr<T> Function() computation) {
    if (_isFlutterTest) {
      return Future<T>.sync(computation);
    }
    return Isolate.run(computation);
  }

  /// Generates a strictly black-and-white stock/analytics report PDF including
  /// grayscale product thumbnails resolved from cache, data URIs, local storage,
  /// backend stock image API, or HTTP(S) URLs.
  static Future<Uint8List> buildInventoryPdfBytes({
    required List<StockItem> items,
    required String shopName,
    required double revenue,
    required double cost,
    required int unitsSold,
    String? ownerId,
    JengaApiService? apiService,
    PdfHttpImageFetcher? httpImageFetcher,
    DateTime? createdAt,
    bool compress = true,
    String reportTitle = 'STOCK REPORT',
    String? periodLabel,
  }) async {
    final resolvedOwnerId = ownerId ??
        JengaDB.instance.currentUser?.id ??
        JengaDB.instance.inventoryOwnerId ??
        '';
    final resolvedApi = apiService ?? JengaApiService.instance;

    // Load the logo and resolve product thumbnails concurrently.
    final logoFuture = _loadMonochromeLogoRaster();
    final imagesFuture = _resolveProductImages(
      items: items,
      ownerId: resolvedOwnerId,
      apiService: resolvedApi,
      httpImageFetcher: httpImageFetcher,
    );
    final logo = await logoFuture;
    final itemImages = await imagesFuture;

    final reportTime = createdAt ?? DateTime.now();
    final safeShopName = sanitizePdfText(shopName, maxLength: 96);
    final safeReportTitle = sanitizePdfText(
      reportTitle.isEmpty ? 'STOCK REPORT' : reportTitle,
      maxLength: 48,
    );
    final safePeriod =
        periodLabel == null ? '' : sanitizePdfText(periodLabel, maxLength: 48);

    final snapshots = items
        .map(
          (item) => _PdfItemSnapshot(
            id: sanitizePdfText(item.id, maxLength: 36),
            name: sanitizePdfText(item.name, maxLength: 80),
            category: sanitizePdfText(item.category, maxLength: 40),
            sku: sanitizePdfText(item.sku, maxLength: 40),
            costPrice: item.costPrice,
            price: item.price,
            stockRemaining: item.stockRemaining,
            unitsSold: item.unitsSold,
            reorderLevel: item.reorderLevel,
            isLowOrOut: item.isLowStock || item.isOutOfStock,
            imageKey: item.imageUrl.trim(),
          ),
        )
        .toList(growable: false);

    final payload = _PdfBuildPayload(
      items: snapshots,
      shopName: safeShopName,
      reportTitle: safeReportTitle,
      periodLabel: safePeriod,
      revenue: revenue,
      cost: cost,
      unitsSold: unitsSold,
      createdAtMs: reportTime.millisecondsSinceEpoch,
      compress: compress,
      logo: logo,
      itemImages: itemImages,
    );

    // Run PDF layout & zlib serialization off the UI thread so the screen
    // never drops frames even on large inventories.
    return _runBackground(() => _buildPdfDocumentSync(payload));
  }

  static Future<Uint8List> _buildPdfDocumentSync(
      _PdfBuildPayload payload) async {
    final reportTime = DateTime.fromMillisecondsSinceEpoch(payload.createdAtMs);
    final document = pw.Document(compress: payload.compress);
    final totalOnHand =
        payload.items.fold<int>(0, (sum, item) => sum + item.stockRemaining);
    final lowStockCount = payload.items.where((item) => item.isLowOrOut).length;

    final logoImage = payload.logo == null
        ? null
        : pw.RawImage(
            bytes: payload.logo!.bytes,
            width: payload.logo!.width,
            height: payload.logo!.height,
          );

    final rawImages = <String, pw.ImageProvider>{};
    payload.itemImages.forEach((key, raster) {
      if (raster != null) {
        rawImages[key] = pw.RawImage(
          bytes: raster.bytes,
          width: raster.width,
          height: raster.height,
        );
      }
    });

    document.addPage(
      pw.MultiPage(
        pageFormat: PdfPageFormat.a4.landscape,
        margin: const pw.EdgeInsets.all(24),
        maxPages: _maxReportPages,
        header: (context) => pw.Container(
          padding: const pw.EdgeInsets.only(bottom: 10),
          decoration: const pw.BoxDecoration(
            border: pw.Border(
              bottom: pw.BorderSide(color: PdfColors.black, width: 1.5),
            ),
          ),
          child: pw.Row(
            crossAxisAlignment: pw.CrossAxisAlignment.center,
            children: [
              if (logoImage != null)
                pw.Image(logoImage,
                    width: 44, height: 44, fit: pw.BoxFit.contain)
              else
                pw.Container(
                  width: 44,
                  height: 44,
                  alignment: pw.Alignment.center,
                  decoration: pw.BoxDecoration(
                    color: PdfColors.black,
                    borderRadius: pw.BorderRadius.circular(6),
                  ),
                  child: pw.Text(
                    'JB',
                    style: pw.TextStyle(
                      fontSize: 16,
                      fontWeight: pw.FontWeight.bold,
                      color: PdfColors.white,
                    ),
                  ),
                ),
              pw.SizedBox(width: 12),
              pw.Expanded(
                child: pw.Column(
                  crossAxisAlignment: pw.CrossAxisAlignment.start,
                  children: [
                    pw.Text(
                      'JengaBiz',
                      style: pw.TextStyle(
                        fontSize: 19,
                        fontWeight: pw.FontWeight.bold,
                        color: PdfColors.black,
                      ),
                    ),
                    pw.Text(
                      payload.shopName.isEmpty
                          ? 'Stock and Inventory Report'
                          : payload.shopName,
                      style: const pw.TextStyle(
                        fontSize: 11,
                        color: PdfColors.grey800,
                      ),
                    ),
                  ],
                ),
              ),
              pw.Column(
                crossAxisAlignment: pw.CrossAxisAlignment.end,
                children: [
                  pw.Text(
                    payload.reportTitle.isEmpty
                        ? 'STOCK REPORT'
                        : payload.reportTitle,
                    style: pw.TextStyle(
                      fontSize: 10,
                      fontWeight: pw.FontWeight.bold,
                      color: PdfColors.black,
                    ),
                  ),
                  pw.Text(
                    payload.periodLabel.isEmpty
                        ? _dateLabel(reportTime)
                        : '${payload.periodLabel}  |  ${_dateLabel(reportTime)}',
                    style: const pw.TextStyle(
                      fontSize: 8,
                      color: PdfColors.grey700,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        footer: (context) => pw.Container(
          alignment: pw.Alignment.centerRight,
          padding: const pw.EdgeInsets.only(top: 8),
          decoration: const pw.BoxDecoration(
            border: pw.Border(
              top: pw.BorderSide(color: PdfColors.grey600, width: 0.75),
            ),
          ),
          child: pw.Text(
            'Page ${context.pageNumber} of ${context.pagesCount}  |  info@mftechnologies.org  |  0748329410 / 0712742991',
            style: const pw.TextStyle(fontSize: 8, color: PdfColors.grey700),
          ),
        ),
        build: (context) => [
          pw.SizedBox(height: 12),
          pw.Row(
            children: [
              _summary('Products', '${payload.items.length}'),
              _summary('Units on hand', '$totalOnHand'),
              _summary('Units sold', '${payload.unitsSold}'),
              _summary('Low / out of stock', '$lowStockCount'),
              _summary('Sales value', 'KES ${_money(payload.revenue)}'),
              _summary('Cost of goods sold', 'KES ${_money(payload.cost)}',
                  isLast: true),
            ],
          ),
          pw.SizedBox(height: 14),
          pw.Text(
            'Inventory details',
            style: pw.TextStyle(
              fontSize: 12.5,
              fontWeight: pw.FontWeight.bold,
              color: PdfColors.black,
            ),
          ),
          pw.SizedBox(height: 6),
          if (payload.items.isEmpty)
            pw.Container(
              padding: const pw.EdgeInsets.all(14),
              decoration: pw.BoxDecoration(
                color: PdfColors.grey100,
                border: pw.Border.all(color: PdfColors.grey600, width: 0.75),
                borderRadius: pw.BorderRadius.circular(4),
              ),
              child: pw.Text(
                'No stock items have been added yet.',
                style: const pw.TextStyle(color: PdfColors.black),
              ),
            )
          else
            pw.Table(
              border: pw.TableBorder.all(color: PdfColors.grey600, width: 0.5),
              defaultVerticalAlignment: pw.TableCellVerticalAlignment.middle,
              columnWidths: const {
                0: pw.FixedColumnWidth(48),
                1: pw.FixedColumnWidth(58),
                2: pw.FlexColumnWidth(1.6),
                3: pw.FixedColumnWidth(84),
                4: pw.FixedColumnWidth(72),
                5: pw.FixedColumnWidth(62),
                6: pw.FixedColumnWidth(62),
                7: pw.FixedColumnWidth(46),
                8: pw.FixedColumnWidth(42),
                9: pw.FixedColumnWidth(52),
              },
              children: [
                pw.TableRow(
                  repeat: true,
                  decoration: const pw.BoxDecoration(color: PdfColors.black),
                  children: [
                    _headerCell('Photo', align: pw.TextAlign.center),
                    _headerCell('ID'),
                    _headerCell('Product'),
                    _headerCell('Category'),
                    _headerCell('SKU'),
                    _headerCell('Cost (KES)', align: pw.TextAlign.right),
                    _headerCell('Price (KES)', align: pw.TextAlign.right),
                    _headerCell('On hand', align: pw.TextAlign.right),
                    _headerCell('Sold', align: pw.TextAlign.right),
                    _headerCell('Reorder at', align: pw.TextAlign.right),
                  ],
                ),
                for (var idx = 0; idx < payload.items.length; idx++)
                  _itemRow(
                    payload.items[idx],
                    rawImages[payload.items[idx].imageKey],
                    shaded: idx.isOdd,
                  ),
              ],
            ),
          pw.SizedBox(height: 10),
          pw.Text(
            'Prepared by JengaBiz | info@mftechnologies.org | 0748329410 | 0712742991',
            style: const pw.TextStyle(fontSize: 8, color: PdfColors.grey700),
          ),
        ],
      ),
    );

    return document.save();
  }

  /// Generates the black-and-white inventory PDF and opens the system share sheet.
  static Future<void> shareInventory({
    required List<StockItem> items,
    required String shopName,
    required double revenue,
    required double cost,
    required int unitsSold,
    String? ownerId,
    JengaApiService? apiService,
    PdfHttpImageFetcher? httpImageFetcher,
    String reportTitle = 'STOCK REPORT',
    String? periodLabel,
  }) async {
    final createdAt = DateTime.now();
    final bytes = await buildInventoryPdfBytes(
      items: items,
      shopName: shopName,
      revenue: revenue,
      cost: cost,
      unitsSold: unitsSold,
      ownerId: ownerId,
      apiService: apiService,
      httpImageFetcher: httpImageFetcher,
      createdAt: createdAt,
      reportTitle: reportTitle,
      periodLabel: periodLabel,
    );
    final date =
        '${createdAt.year}${createdAt.month.toString().padLeft(2, '0')}${createdAt.day.toString().padLeft(2, '0')}';
    final prefix =
        reportTitle.toLowerCase().contains('analytic') ? 'analytics' : 'stock';
    final filename = 'jengabiz-$prefix-$date.pdf';
    final safeShop = sanitizePdfText(shopName, maxLength: 64);
    final subject = safeShop.isEmpty
        ? 'JengaBiz $reportTitle ($date)'
        : '$safeShop - JengaBiz $reportTitle ($date)';
    final periodNote = periodLabel == null || periodLabel.trim().isEmpty
        ? ''
        : ' (${sanitizePdfText(periodLabel)})';
    final shareText =
        'JengaBiz $reportTitle$periodNote - ${items.length} products.';

    if (debugShareOverride != null) {
      await debugShareOverride!(bytes, filename, subject, shareText);
      return;
    }

    await _sharePdfBytes(
      bytes: bytes,
      filename: filename,
      subject: subject,
      text: shareText,
    );
  }

  static Future<Directory> _resolveExportDirectory() async {
    Directory? base;
    try {
      base = await getTemporaryDirectory();
    } catch (_) {}
    if (base == null) {
      try {
        base = await getApplicationDocumentsDirectory();
      } catch (_) {}
    }
    base ??= Directory.systemTemp;
    final dir =
        Directory('${base.path}${Platform.pathSeparator}jengabiz_reports');
    if (!await dir.exists()) {
      await dir.create(recursive: true);
    }
    return dir;
  }

  static Future<void> _pruneOldExports(Directory dir) async {
    try {
      final cutoff = DateTime.now().subtract(const Duration(hours: 1));
      await for (final entity in dir.list()) {
        if (entity is! File) continue;
        final stat = await entity.stat();
        if (stat.modified.isBefore(cutoff)) {
          await entity.delete();
        }
      }
    } catch (_) {}
  }

  static Future<void> _sharePdfBytes({
    required Uint8List bytes,
    required String filename,
    required String subject,
    required String text,
  }) async {
    if (bytes.isEmpty) {
      throw StateError('Generated PDF document is empty.');
    }

    Directory? exportDir;
    Object? sharePlusError;
    try {
      exportDir = await _resolveExportDirectory();
      final exportFile = File(
        '${exportDir.path}${Platform.pathSeparator}$filename',
      );
      await exportFile.writeAsBytes(bytes);

      final result = await SharePlus.instance.share(
        ShareParams(
          files: [
            XFile(
              exportFile.path,
              mimeType: 'application/pdf',
              name: filename,
            ),
          ],
          subject: subject,
          text: text,
          title: subject,
        ),
      );
      unawaited(_pruneOldExports(exportDir));
      if (result.status != ShareResultStatus.unavailable) {
        return;
      }
    } catch (e) {
      sharePlusError = e;
      if (exportDir != null) {
        unawaited(_pruneOldExports(exportDir));
      }
    }

    try {
      final shared = await Printing.sharePdf(
        bytes: bytes,
        filename: filename,
        subject: subject,
        body: text,
      );
      if (shared) return;
    } catch (_) {}

    try {
      final printed = await Printing.layoutPdf(
        onLayout: (_) async => bytes,
        name: filename,
      );
      if (printed) return;
    } catch (_) {}

    if (sharePlusError != null) {
      throw sharePlusError;
    }
    throw StateError('No system share or print handler was available.');
  }

  static final bool _isFlutterTest =
      Platform.environment['FLUTTER_TEST'] == 'true';

  /// Decodes raw image bytes natively via Flutter's C++ Skia codec at target
  /// thumbnail dimensions (fast subsampling for multi-megapixel photos), falling
  /// back to pure-Dart decoding when needed (including headless widget tests
  /// where FakeAsync blocks ui.Image.toByteData), and converts RGBA pixels in
  /// place into monochrome grayscale.
  static Future<_GrayscaleRaster?> _decodeGrayscaleRasterFast(
    Uint8List rawBytes, {
    int maxSize = _thumbnailMaxSize,
    bool cropSquare = true,
    bool preserveAlpha = false,
  }) async {
    if (rawBytes.isEmpty) return null;
    if (!_isFlutterTest) {
      try {
        final targetDim = math.max(maxSize, 1);
        final codec = await ui.instantiateImageCodec(
          rawBytes,
          targetWidth: targetDim,
        );
        final frame = await codec.getNextFrame();
        final image = frame.image;
        final byteData =
            await image.toByteData(format: ui.ImageByteFormat.rawRgba);
        final srcWidth = image.width;
        final srcHeight = image.height;
        image.dispose();
        codec.dispose();
        if (byteData != null && srcWidth > 0 && srcHeight > 0) {
          return _rgbaBufferToGrayscaleRaster(
            byteData.buffer.asUint8List(),
            srcWidth,
            srcHeight,
            maxSize: maxSize,
            cropSquare: cropSquare,
            preserveAlpha: preserveAlpha,
          );
        }
      } catch (_) {}
    }

    return _runBackground(
      () => _decodeGrayscaleRasterSync(
        rawBytes,
        maxSize: maxSize,
        cropSquare: cropSquare,
        preserveAlpha: preserveAlpha,
      ),
    );
  }

  static _GrayscaleRaster _rgbaBufferToGrayscaleRaster(
    Uint8List rgba,
    int srcWidth,
    int srcHeight, {
    required int maxSize,
    required bool cropSquare,
    required bool preserveAlpha,
  }) {
    if (!cropSquare || srcWidth == srcHeight) {
      final out = Uint8List.fromList(rgba);
      for (var i = 0; i + 3 < out.length; i += 4) {
        final a = out[i + 3];
        final lum =
            ((299 * out[i] + 587 * out[i + 1] + 114 * out[i + 2]) ~/ 1000)
                .clamp(0, 255);
        if (preserveAlpha) {
          out[i] = lum;
          out[i + 1] = lum;
          out[i + 2] = lum;
        } else {
          final composited =
              a == 255 ? lum : ((lum * a + 255 * (255 - a)) ~/ 255);
          out[i] = composited;
          out[i + 1] = composited;
          out[i + 2] = composited;
          out[i + 3] = 255;
        }
      }
      return _GrayscaleRaster(bytes: out, width: srcWidth, height: srcHeight);
    }

    final side = math.min(srcWidth, srcHeight);
    final offsetX = (srcWidth - side) ~/ 2;
    final offsetY = (srcHeight - side) ~/ 2;
    final out = Uint8List(side * side * 4);
    var dst = 0;
    for (var y = 0; y < side; y++) {
      var src = ((offsetY + y) * srcWidth + offsetX) * 4;
      for (var x = 0; x < side; x++) {
        final r = rgba[src];
        final g = rgba[src + 1];
        final b = rgba[src + 2];
        final a = rgba[src + 3];
        final lum = ((299 * r + 587 * g + 114 * b) ~/ 1000).clamp(0, 255);
        final composited = preserveAlpha || a == 255
            ? lum
            : ((lum * a + 255 * (255 - a)) ~/ 255);
        out[dst] = composited;
        out[dst + 1] = composited;
        out[dst + 2] = composited;
        out[dst + 3] = preserveAlpha ? a : 255;
        src += 4;
        dst += 4;
      }
    }
    return _GrayscaleRaster(bytes: out, width: side, height: side);
  }

  static _GrayscaleRaster? _decodeGrayscaleRasterSync(
    Uint8List rawBytes, {
    required int maxSize,
    required bool cropSquare,
    required bool preserveAlpha,
  }) {
    if (rawBytes.isEmpty) return null;
    try {
      final decoded = img.decodeImage(rawBytes);
      if (decoded == null) return null;
      final resized = cropSquare
          ? img.copyResizeCropSquare(
              decoded,
              size: maxSize,
              interpolation: img.Interpolation.average,
            )
          : (decoded.width > maxSize || decoded.height > maxSize)
              ? img.copyResize(
                  decoded,
                  width: decoded.width >= decoded.height ? maxSize : null,
                  height: decoded.height > decoded.width ? maxSize : null,
                  interpolation: img.Interpolation.average,
                )
              : decoded;
      final grayscale = img.grayscale(resized);
      final rgba = Uint8List(grayscale.width * grayscale.height * 4);
      var offset = 0;
      for (final pixel in grayscale) {
        final lum = pixel.r.round().clamp(0, 255);
        final a = preserveAlpha ? pixel.a.round().clamp(0, 255) : 255;
        final composited = preserveAlpha || a == 255
            ? lum
            : ((lum * a + 255 * (255 - a)) ~/ 255);
        rgba[offset] = composited;
        rgba[offset + 1] = composited;
        rgba[offset + 2] = composited;
        rgba[offset + 3] = a;
        offset += 4;
      }
      return _GrayscaleRaster(
        bytes: rgba,
        width: grayscale.width,
        height: grayscale.height,
      );
    } catch (_) {
      return null;
    }
  }

  /// Decodes raw image bytes, resizes them cleanly, and converts all pixels
  /// to monochrome grayscale PNG bytes suitable for black-and-white PDF printing.
  static Uint8List? toGrayscaleBytes(
    Uint8List rawBytes, {
    int maxSize = 96,
    bool cropSquare = false,
  }) {
    if (rawBytes.isEmpty) return null;
    try {
      final decoded = img.decodeImage(rawBytes);
      if (decoded == null) return null;
      final resized = cropSquare
          ? img.copyResizeCropSquare(
              decoded,
              size: maxSize,
              interpolation: img.Interpolation.average,
            )
          : (decoded.width > maxSize || decoded.height > maxSize)
              ? img.copyResize(
                  decoded,
                  width: decoded.width >= decoded.height ? maxSize : null,
                  height: decoded.height > decoded.width ? maxSize : null,
                  interpolation: img.Interpolation.average,
                )
              : decoded;
      final grayscale = img.grayscale(resized);
      return Uint8List.fromList(img.encodePng(grayscale, level: 1));
    } catch (_) {
      return null;
    }
  }

  static String _thumbCacheKey(String ownerId, String url) => '$ownerId|$url';

  static void _cacheThumbnail(String key, _GrayscaleRaster raster) {
    _thumbnailCache.remove(key);
    _thumbnailCache[key] = raster;
    while (_thumbnailCache.length > _maxMemoryCachedThumbnails) {
      _thumbnailCache.remove(_thumbnailCache.keys.first);
    }
  }

  static Future<Map<String, _GrayscaleRaster?>> _resolveProductImages({
    required List<StockItem> items,
    required String ownerId,
    required JengaApiService apiService,
    PdfHttpImageFetcher? httpImageFetcher,
  }) async {
    final uniqueUrls = items
        .map((item) => item.imageUrl.trim())
        .where((url) => url.isNotEmpty)
        .toSet()
        .toList();
    final results = <String, _GrayscaleRaster?>{};
    if (uniqueUrls.isEmpty) return results;

    final uncachedUrls = <String>[];
    for (final url in uniqueUrls) {
      final key = _thumbCacheKey(ownerId, url);
      final cached = _thumbnailCache[key];
      if (cached != null) {
        results[url] = cached;
      } else {
        uncachedUrls.add(url);
      }
    }
    if (uncachedUrls.isEmpty) return results;

    // Resolve local (data URIs and cached disk images) immediately in parallel,
    // without consuming network budget.
    final remoteUrls = <String>[];
    final localRawFutures = <Future<void>>[];
    for (final url in uncachedUrls) {
      if (url.startsWith('data:image/')) {
        localRawFutures.add(() async {
          final raw = _decodeDataImageUri(url);
          if (raw == null || raw.isEmpty) {
            results[url] = null;
            return;
          }
          final raster = await _decodeGrayscaleRasterFast(raw);
          results[url] = raster;
          if (raster != null) {
            _cacheThumbnail(_thumbCacheKey(ownerId, url), raster);
          }
        }());
      } else if (url.startsWith('stock-image:')) {
        localRawFutures.add(() async {
          final itemId = url.substring('stock-image:'.length);
          if (!RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(itemId)) {
            results[url] = null;
            return;
          }
          if (ownerId.isNotEmpty) {
            try {
              final cachedFile = await StockImageCacheService.instance
                  .getImage(ownerId, itemId);
              if (cachedFile != null) {
                final bytes = await cachedFile.readAsBytes();
                if (bytes.isNotEmpty) {
                  final raster = await _decodeGrayscaleRasterFast(bytes);
                  results[url] = raster;
                  if (raster != null) {
                    _cacheThumbnail(_thumbCacheKey(ownerId, url), raster);
                  }
                  return;
                }
              }
            } catch (_) {}
          }
          remoteUrls.add(url);
        }());
      } else if (url.startsWith('http://') || url.startsWith('https://')) {
        remoteUrls.add(url);
      } else {
        results[url] = null;
      }
    }
    if (localRawFutures.isNotEmpty) {
      await Future.wait(localRawFutures);
    }

    if (remoteUrls.isEmpty) return results;

    // Fetch uncached remote URLs concurrently with a shared HttpClient and a
    // strict total network deadline so poor connectivity never stalls exports.
    final sharedClient = HttpClient()..connectionTimeout = _remoteImageTimeout;
    final deadline = DateTime.now().add(_totalRemoteImageBudget);
    var cursor = 0;

    Future<void> worker() async {
      while (true) {
        final remaining = deadline.difference(DateTime.now());
        if (remaining <= Duration.zero || cursor >= remoteUrls.length) {
          return;
        }
        final url = remoteUrls[cursor++];
        try {
          final perItemTimeout =
              remaining < _remoteImageTimeout ? remaining : _remoteImageTimeout;
          final rawBytes = await _loadRemoteImageBytes(
            url: url,
            ownerId: ownerId,
            apiService: apiService,
            httpImageFetcher: httpImageFetcher,
            sharedClient: sharedClient,
          ).timeout(perItemTimeout, onTimeout: () => null);
          if (rawBytes == null || rawBytes.isEmpty) {
            results[url] = null;
            continue;
          }
          final raster = await _decodeGrayscaleRasterFast(rawBytes);
          results[url] = raster;
          if (raster != null) {
            _cacheThumbnail(_thumbCacheKey(ownerId, url), raster);
          }
        } catch (_) {
          results[url] = null;
        }
      }
    }

    try {
      final workerCount = math.min(_maxConcurrentImageLoads, remoteUrls.length);
      await Future.wait(List.generate(workerCount, (_) => worker()))
          .timeout(_totalRemoteImageBudget, onTimeout: () => const <void>[]);
    } finally {
      sharedClient.close(force: true);
    }

    return results;
  }

  static Uint8List? _decodeDataImageUri(String url) {
    final comma = url.indexOf(',');
    if (comma < 0) return null;
    try {
      return Uint8List.fromList(base64Decode(url.substring(comma + 1)));
    } catch (_) {
      return null;
    }
  }

  static Future<Uint8List?> _loadRemoteImageBytes({
    required String url,
    required String ownerId,
    required JengaApiService apiService,
    required HttpClient sharedClient,
    PdfHttpImageFetcher? httpImageFetcher,
  }) async {
    if (url.startsWith('stock-image:')) {
      final itemId = url.substring('stock-image:'.length);
      if (!RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(itemId)) return null;
      try {
        final remote = await apiService
            .fetchStockImage(itemId)
            .timeout(_remoteImageTimeout);
        if (remote != null && remote.isNotEmpty) {
          if (ownerId.isNotEmpty) {
            unawaited(
              StockImageCacheService.instance
                  .saveImage(ownerId, itemId, remote)
                  .then<void>((_) {}, onError: (_) {}),
            );
          }
          return remote;
        }
      } catch (_) {}
      return null;
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      if (httpImageFetcher != null) {
        try {
          return await httpImageFetcher(url);
        } catch (_) {
          return null;
        }
      }
      return _fetchHttpImageBytes(sharedClient, url);
    }
    return null;
  }

  static Future<Uint8List?> _fetchHttpImageBytes(
    HttpClient client,
    String url,
  ) async {
    final uri = Uri.tryParse(url);
    if (uri == null || !uri.hasAuthority) return null;
    try {
      final request = await client.getUrl(uri).timeout(_remoteImageTimeout);
      request.followRedirects = true;
      request.headers.set(
        HttpHeaders.acceptHeader,
        'image/jpeg, image/png, image/webp, image/*',
      );
      final response = await request.close().timeout(_remoteImageTimeout);
      if (response.statusCode != HttpStatus.ok ||
          response.contentLength > _maxRemoteImageBytes) {
        await response.drain<void>();
        return null;
      }
      final builder = BytesBuilder(copy: false);
      await for (final chunk in response.timeout(_remoteImageTimeout)) {
        if (builder.length + chunk.length > _maxRemoteImageBytes) {
          return null;
        }
        builder.add(chunk);
      }
      final bytes = builder.takeBytes();
      return bytes.isEmpty ? null : bytes;
    } catch (_) {
      return null;
    }
  }

  static pw.Widget _headerCell(
    String text, {
    pw.TextAlign align = pw.TextAlign.left,
  }) =>
      pw.Padding(
        padding: const pw.EdgeInsets.symmetric(horizontal: 5, vertical: 6),
        child: pw.Text(
          text,
          textAlign: align,
          style: pw.TextStyle(
            color: PdfColors.white,
            fontSize: 7.5,
            fontWeight: pw.FontWeight.bold,
          ),
        ),
      );

  static pw.TableRow _itemRow(
    _PdfItemSnapshot item,
    pw.ImageProvider? image, {
    required bool shaded,
  }) =>
      pw.TableRow(
        decoration: pw.BoxDecoration(
          color: shaded ? PdfColors.grey100 : PdfColors.white,
        ),
        children: [
          pw.Container(
            padding: const pw.EdgeInsets.all(4),
            alignment: pw.Alignment.center,
            child: image != null
                ? pw.Container(
                    width: 34,
                    height: 34,
                    decoration: pw.BoxDecoration(
                      color: PdfColors.white,
                      border:
                          pw.Border.all(color: PdfColors.grey600, width: 0.5),
                    ),
                    child: pw.Image(image, fit: pw.BoxFit.cover),
                  )
                : pw.Container(
                    width: 34,
                    height: 34,
                    alignment: pw.Alignment.center,
                    decoration: pw.BoxDecoration(
                      color: PdfColors.grey200,
                      border:
                          pw.Border.all(color: PdfColors.grey600, width: 0.5),
                    ),
                    child: pw.Text(
                      'No\nphoto',
                      textAlign: pw.TextAlign.center,
                      style: const pw.TextStyle(
                        fontSize: 5.5,
                        color: PdfColors.grey700,
                      ),
                    ),
                  ),
          ),
          _bodyCell(item.id),
          _bodyCell(item.name, bold: true),
          _bodyCell(item.category),
          _bodyCell(item.sku),
          _bodyCell(_money(item.costPrice), align: pw.TextAlign.right),
          _bodyCell(_money(item.price), align: pw.TextAlign.right),
          _bodyCell('${item.stockRemaining}', align: pw.TextAlign.right),
          _bodyCell('${item.unitsSold}', align: pw.TextAlign.right),
          _bodyCell('${item.reorderLevel}', align: pw.TextAlign.right),
        ],
      );

  static pw.Widget _bodyCell(
    String text, {
    pw.TextAlign align = pw.TextAlign.left,
    bool bold = false,
  }) =>
      pw.Padding(
        padding: const pw.EdgeInsets.symmetric(horizontal: 5, vertical: 5),
        child: pw.Text(
          text,
          textAlign: align,
          style: pw.TextStyle(
            fontSize: 7,
            fontWeight: bold ? pw.FontWeight.bold : pw.FontWeight.normal,
            color: PdfColors.black,
          ),
        ),
      );

  static pw.Widget _summary(
    String label,
    String value, {
    bool isLast = false,
  }) =>
      pw.Expanded(
        child: pw.Container(
          margin: pw.EdgeInsets.only(right: isLast ? 0 : 6),
          padding: const pw.EdgeInsets.all(8),
          decoration: pw.BoxDecoration(
            color: PdfColors.grey100,
            borderRadius: pw.BorderRadius.circular(4),
            border: pw.Border.all(color: PdfColors.black, width: 0.75),
          ),
          child: pw.Column(
            crossAxisAlignment: pw.CrossAxisAlignment.start,
            children: [
              pw.Text(
                label,
                style:
                    const pw.TextStyle(fontSize: 7, color: PdfColors.grey700),
              ),
              pw.SizedBox(height: 4),
              pw.Text(
                value,
                style: pw.TextStyle(
                  fontSize: 9,
                  fontWeight: pw.FontWeight.bold,
                  color: PdfColors.black,
                ),
              ),
            ],
          ),
        ),
      );

  static String _money(num value) => value.toStringAsFixed(2);

  static String _dateLabel(DateTime value) =>
      '${value.day.toString().padLeft(2, '0')}/${value.month.toString().padLeft(2, '0')}/${value.year}';
}
