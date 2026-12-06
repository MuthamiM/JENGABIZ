import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../services/api_service.dart';
import '../services/stock_image_cache_service.dart';
import 'shimmer.dart';

class StockSampleArtwork extends StatelessWidget {
  const StockSampleArtwork({
    super.key,
    this.name,
    this.category,
    this.width = 70,
    this.height = 70,
    this.borderRadius = 12,
  });

  final String? name;
  final String? category;
  final double width;
  final double height;
  final double borderRadius;

  static const _fallbackPalettes = <List<Color>>[
    [Color(0xFF3E7BFA), Color(0xFF1849C6)],
    [Color(0xFF14B8A6), Color(0xFF0F766E)],
    [Color(0xFF6366F1), Color(0xFF4338CA)],
    [Color(0xFFF59E0B), Color(0xFFD97706)],
    [Color(0xFFEC4899), Color(0xFFBE185D)],
    [Color(0xFF10B981), Color(0xFF047857)],
  ];

  static ({IconData icon, List<Color> gradient}) _resolveVisual(
    String? rawName,
    String? rawCategory,
  ) {
    final text = '${rawName ?? ''} ${rawCategory ?? ''}'.toLowerCase();
    final n = (rawName ?? '').toLowerCase();

    if (text.contains('laptop') ||
        text.contains('elitebook') ||
        text.contains('notebook') ||
        text.contains('computer')) {
      if (n.contains('sleeve') || n.contains('bag') || n.contains('backpack')) {
        return (
          icon: Icons.work_outline_rounded,
          gradient: const [Color(0xFF475569), Color(0xFF1E293B)],
        );
      }
      if (n.contains('stand')) {
        return (
          icon: Icons.laptop_chromebook_rounded,
          gradient: const [Color(0xFF64748B), Color(0xFF334155)],
        );
      }
      return (
        icon: Icons.laptop_mac_rounded,
        gradient: const [Color(0xFF3B82F6), Color(0xFF1D4ED8)],
      );
    }
    if (text.contains('monitor') ||
        text.contains('screen') ||
        text.contains('display') ||
        text.contains('tv')) {
      return (
        icon: Icons.desktop_windows_rounded,
        gradient: const [Color(0xFF2563EB), Color(0xFF1E40AF)],
      );
    }
    if (text.contains('charger') ||
        text.contains('power bank') ||
        text.contains('battery') ||
        text.contains('adapter')) {
      return (
        icon: Icons.battery_charging_full_rounded,
        gradient: const [Color(0xFF6366F1), Color(0xFF3730A3)],
      );
    }
    if (text.contains('mouse')) {
      return (
        icon: Icons.mouse_rounded,
        gradient: const [Color(0xFF0EA5E9), Color(0xFF0369A1)],
      );
    }
    if (text.contains('keyboard')) {
      return (
        icon: Icons.keyboard_rounded,
        gradient: const [Color(0xFF6366F1), Color(0xFF4338CA)],
      );
    }
    if (text.contains('router') ||
        text.contains('wi-fi') ||
        text.contains('wifi')) {
      return (
        icon: Icons.router_rounded,
        gradient: const [Color(0xFF0D9488), Color(0xFF115E59)],
      );
    }
    if (text.contains('webcam') || text.contains('camera')) {
      return (
        icon: Icons.videocam_rounded,
        gradient: const [Color(0xFF7C3AED), Color(0xFF5B21B6)],
      );
    }
    if (text.contains('speaker') ||
        text.contains('headphone') ||
        text.contains('audio') ||
        text.contains('earphone')) {
      return (
        icon: Icons.headphones_rounded,
        gradient: const [Color(0xFFEC4899), Color(0xFF9D174D)],
      );
    }
    if (text.contains('ssd') ||
        text.contains('ram') ||
        text.contains('flash') ||
        text.contains('memory') ||
        text.contains('storage')) {
      return (
        icon: Icons.memory_rounded,
        gradient: const [Color(0xFF10B981), Color(0xFF047857)],
      );
    }
    if (text.contains('cable') ||
        text.contains('hub') ||
        text.contains('hdmi') ||
        text.contains('ethernet') ||
        text.contains('usb')) {
      return (
        icon: Icons.cable_rounded,
        gradient: const [Color(0xFF06B6D4), Color(0xFF0E7490)],
      );
    }
    if (text.contains('thermal') ||
        text.contains('hardware') ||
        text.contains('tool')) {
      return (
        icon: Icons.handyman_rounded,
        gradient: const [Color(0xFF64748B), Color(0xFF334155)],
      );
    }
    if (text.contains('oil') ||
        text.contains('fat') ||
        text.contains('cooking') ||
        text.contains('royco') ||
        text.contains('spice')) {
      return (
        icon: Icons.water_drop_rounded,
        gradient: const [Color(0xFFFF8A3D), Color(0xFFDD4B14)],
      );
    }
    if (text.contains('rice') ||
        text.contains('beans') ||
        text.contains('ndengu') ||
        text.contains('lentil')) {
      return (
        icon: Icons.rice_bowl_rounded,
        gradient: const [Color(0xFFF59E0B), Color(0xFFB45309)],
      );
    }
    if (text.contains('flour') ||
        text.contains('unga') ||
        text.contains('maize') ||
        text.contains('bread') ||
        text.contains('sugar') ||
        text.contains('salt') ||
        text.contains('food') ||
        text.contains('staple')) {
      return (
        icon: Icons.bakery_dining_rounded,
        gradient: const [Color(0xFFF59E0B), Color(0xFFC2410C)],
      );
    }
    if (text.contains('tea') ||
        text.contains('coffee') ||
        text.contains('milk') ||
        text.contains('soda') ||
        text.contains('juice') ||
        text.contains('water') ||
        text.contains('drink') ||
        text.contains('beverage')) {
      return (
        icon: Icons.local_cafe_rounded,
        gradient: const [Color(0xFF38BDF8), Color(0xFF0284C7)],
      );
    }
    if (text.contains('soap') ||
        text.contains('detergent') ||
        text.contains('clean') ||
        text.contains('hygiene')) {
      return (
        icon: Icons.cleaning_services_rounded,
        gradient: const [Color(0xFF2DD4BF), Color(0xFF0F766E)],
      );
    }
    if (text.contains('airtime') ||
        text.contains('phone') ||
        text.contains('sim')) {
      return (
        icon: Icons.smartphone_rounded,
        gradient: const [Color(0xFF22C55E), Color(0xFF15803D)],
      );
    }
    if (text.contains('book') ||
        text.contains('pen') ||
        text.contains('stationery')) {
      return (
        icon: Icons.menu_book_rounded,
        gradient: const [Color(0xFFA855F7), Color(0xFF7E22CE)],
      );
    }
    if (text.contains('cloth') ||
        text.contains('shirt') ||
        text.contains('shoe') ||
        text.contains('apparel')) {
      return (
        icon: Icons.checkroom_rounded,
        gradient: const [Color(0xFFF43F5E), Color(0xFFBE123C)],
      );
    }

    final seed = text.trim().codeUnits.fold<int>(0, (acc, c) => acc * 31 + c);
    return (
      icon: Icons.inventory_2_rounded,
      gradient: _fallbackPalettes[seed.abs() % _fallbackPalettes.length],
    );
  }

  @override
  Widget build(BuildContext context) {
    final visual = _resolveVisual(name, category);
    final minDim = width < height ? width : height;
    final iconSize = (minDim * 0.42).clamp(16.0, 34.0);
    final haloSize = (minDim * 0.62).clamp(24.0, 48.0);

    return ClipRRect(
      borderRadius: BorderRadius.circular(borderRadius),
      child: SizedBox(
        width: width,
        height: height,
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              colors: visual.gradient,
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
            ),
          ),
          child: CustomPaint(
            painter: _SampleBackdropPainter(),
            child: Column(
              children: [
                Expanded(
                  child: Center(
                    child: Container(
                      width: haloSize,
                      height: haloSize,
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: 0.18),
                        shape: BoxShape.circle,
                        border: Border.all(
                          color: Colors.white.withValues(alpha: 0.25),
                          width: 1,
                        ),
                      ),
                      child: Icon(
                        visual.icon,
                        color: Colors.white,
                        size: iconSize,
                      ),
                    ),
                  ),
                ),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 4,
                    vertical: 2,
                  ),
                  color: Colors.black.withValues(alpha: 0.24),
                  child: const FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text(
                      'SAMPLE',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: Colors.white,
                        fontSize: 7.5,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.9,
                        height: 1.1,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _SampleBackdropPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final highlight = Paint()..color = Colors.white.withValues(alpha: 0.09);
    canvas.drawCircle(
      Offset(size.width * 0.85, size.height * 0.14),
      size.width * 0.34,
      highlight,
    );
    canvas.drawCircle(
      Offset(size.width * 0.12, size.height * 0.78),
      size.width * 0.22,
      highlight,
    );
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

class CachedStockImage extends StatefulWidget {
  const CachedStockImage({
    super.key,
    required this.imageUrl,
    required this.ownerId,
    this.itemName,
    this.category,
    this.width = 70,
    this.height = 70,
  });

  final String imageUrl;
  final String? ownerId;
  final String? itemName;
  final String? category;
  final double width;
  final double height;

  @override
  State<CachedStockImage> createState() => _CachedStockImageState();
}

class _CachedStockImageState extends State<CachedStockImage> {
  static final Map<String, DateTime> _recentFailureByKey = {};
  static const Duration _retryCooldown = Duration(seconds: 2);
  static const int _maxAutoRetries = 2;

  File? _cachedFile;
  Uint8List? _memoryBytes;
  int _loadGeneration = 0;
  int _autoRetryCount = 0;
  bool _finishedInitialLoad = false;
  Timer? _shimmerCapTimer;
  Timer? _retryTimer;

  String? _scopedKey(String ownerId, String? cacheKey) {
    if (cacheKey == null) return null;
    final trimmed = ownerId.trim();
    return trimmed.isEmpty ? cacheKey : '$trimmed:$cacheKey';
  }

  @override
  void initState() {
    super.initState();
    _primeMemory();
    JengaApiService.instance.isOnline.addListener(_onConnectivityChanged);
    StockImageCacheService.instance.revision.addListener(_onCacheUpdated);
    _loadLocalOrRemoteImage();
  }

  @override
  void didUpdateWidget(covariant CachedStockImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.imageUrl != widget.imageUrl ||
        oldWidget.ownerId != widget.ownerId) {
      _retryTimer?.cancel();
      _autoRetryCount = 0;
      _cachedFile = null;
      _memoryBytes = null;
      _finishedInitialLoad = false;
      _primeMemory();
      _loadLocalOrRemoteImage();
    }
  }

  @override
  void dispose() {
    _shimmerCapTimer?.cancel();
    _retryTimer?.cancel();
    JengaApiService.instance.isOnline.removeListener(_onConnectivityChanged);
    StockImageCacheService.instance.revision.removeListener(_onCacheUpdated);
    super.dispose();
  }

  void _onConnectivityChanged() {
    if (JengaApiService.instance.isOnline.value &&
        _cachedFile == null &&
        _memoryBytes == null) {
      _retryTimer?.cancel();
      _autoRetryCount = 0;
      final scoped = _scopedKey(widget.ownerId ?? '', _cacheItemKey);
      if (scoped != null) {
        _recentFailureByKey.remove(scoped);
      }
      _loadLocalOrRemoteImage();
    }
  }

  void _onCacheUpdated() {
    if (!mounted || _memoryBytes != null || _cachedFile != null) return;
    final key = _cacheItemKey;
    if (key == null) return;
    final ownerId = widget.ownerId ?? '';
    final mem = StockImageCacheService.instance.peekMemory(ownerId, key);
    if (mem != null) {
      _shimmerCapTimer?.cancel();
      _retryTimer?.cancel();
      setState(() {
        _memoryBytes = mem;
        _finishedInitialLoad = true;
      });
    }
  }

  void _primeMemory() {
    final key = _cacheItemKey;
    if (key == null) return;
    final ownerId = widget.ownerId ?? '';
    _memoryBytes = StockImageCacheService.instance.peekMemory(ownerId, key);
    if (_memoryBytes != null) {
      _finishedInitialLoad = true;
    }
  }

  String? get _stockImageId {
    const prefix = 'stock-image:';
    if (!widget.imageUrl.startsWith(prefix)) return null;
    final id = widget.imageUrl.substring(prefix.length);
    return RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(id) ? id : null;
  }

  Uri? get _remoteUri {
    final url = widget.imageUrl;
    if (!url.startsWith('http://') && !url.startsWith('https://')) return null;
    final uri = Uri.tryParse(url);
    if (uri == null || !uri.hasAuthority) return null;
    return uri;
  }

  String? get _cacheItemKey =>
      StockImageCacheService.itemKeyForUrl(widget.imageUrl);

  Future<void> _loadLocalOrRemoteImage() async {
    final cacheKey = _cacheItemKey;
    if (cacheKey == null) {
      if (mounted) setState(() => _finishedInitialLoad = true);
      return;
    }
    final ownerId = widget.ownerId ?? '';
    final stockId = _stockImageId;
    final remoteUri = _remoteUri;
    final generation = ++_loadGeneration;
    _shimmerCapTimer?.cancel();
    _shimmerCapTimer = Timer(const Duration(seconds: 4), () {
      if (mounted &&
          generation == _loadGeneration &&
          !_finishedInitialLoad &&
          _memoryBytes == null &&
          _cachedFile == null) {
        setState(() => _finishedInitialLoad = true);
      }
    });

    try {
      final service = StockImageCacheService.instance;

      // 1. Check local storage first (instant offline & online display).
      final localFile = await service.getImage(ownerId, cacheKey);
      if (!mounted || generation != _loadGeneration) return;

      if (localFile != null) {
        _shimmerCapTimer?.cancel();
        final mem = service.peekMemory(ownerId, cacheKey);
        setState(() {
          _cachedFile = localFile;
          if (mem != null) _memoryBytes = mem;
          _finishedInitialLoad = true;
        });

        // If offline or cache was refreshed within the last 6 hours, keep local.
        if (!JengaApiService.instance.isOnline.value) return;
        try {
          final modTime = await localFile.lastModified();
          if (DateTime.now().difference(modTime) < const Duration(hours: 6)) {
            return;
          }
        } catch (_) {
          return;
        }
      }

      if (!JengaApiService.instance.isOnline.value && localFile == null) {
        if (mounted && generation == _loadGeneration) {
          setState(() => _finishedInitialLoad = true);
        }
        return;
      }

      final scopedKey = _scopedKey(ownerId, cacheKey) ?? cacheKey;
      final failedAt = _recentFailureByKey[scopedKey];
      if (failedAt != null &&
          DateTime.now().difference(failedAt) < _retryCooldown) {
        if (mounted && generation == _loadGeneration) {
          setState(() => _finishedInitialLoad = true);
        }
        return;
      }

      // 2. Deduplicated fetch + disk save via ensureCached so prefetch and UI share one request.
      final bytes = localFile == null
          ? await service.ensureCached(
              ownerId: ownerId,
              itemId: cacheKey,
              fetcher: () => stockId != null
                  ? JengaApiService.instance.fetchStockImage(stockId)
                  : remoteUri != null
                      ? JengaApiService.instance.fetchRemoteImage(remoteUri)
                      : Future<Uint8List?>.value(null),
            )
          : (stockId != null
              ? await JengaApiService.instance.fetchStockImage(stockId)
              : remoteUri != null
                  ? await JengaApiService.instance.fetchRemoteImage(remoteUri)
                  : null);
      if (!mounted || generation != _loadGeneration) return;

      if (bytes == null || bytes.isEmpty) {
        _recentFailureByKey[scopedKey] = DateTime.now();
        if (mounted && generation == _loadGeneration) {
          setState(() => _finishedInitialLoad = true);
          if (localFile == null &&
              JengaApiService.instance.isOnline.value &&
              _autoRetryCount < _maxAutoRetries) {
            _autoRetryCount++;
            _retryTimer?.cancel();
            _retryTimer = Timer(_retryCooldown, () {
              if (mounted &&
                  generation == _loadGeneration &&
                  _memoryBytes == null &&
                  _cachedFile == null) {
                _recentFailureByKey.remove(scopedKey);
                _loadLocalOrRemoteImage();
              }
            });
          }
        }
        return;
      }

      _recentFailureByKey.remove(scopedKey);
      _retryTimer?.cancel();
      _autoRetryCount = 0;
      _shimmerCapTimer?.cancel();
      setState(() {
        _memoryBytes = bytes;
        _finishedInitialLoad = true;
      });
      if (localFile != null) {
        try {
          final savedFile = await service.saveImage(ownerId, cacheKey, bytes);
          if (mounted && generation == _loadGeneration) {
            setState(() => _cachedFile = savedFile);
          }
        } catch (_) {
          // Memory bytes are already displayed even if disk persistence failed.
        }
      } else {
        final savedFile = await service.getImage(ownerId, cacheKey);
        if (mounted && generation == _loadGeneration && savedFile != null) {
          setState(() {
            _cachedFile = savedFile;
            _finishedInitialLoad = true;
          });
        }
      }
    } catch (_) {
      // Keep local image or cleanly display sample artwork.
    } finally {
      if (generation == _loadGeneration) {
        _shimmerCapTimer?.cancel();
        if (mounted && !_finishedInitialLoad) {
          setState(() => _finishedInitialLoad = true);
        }
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    Widget sampleArtwork() => StockSampleArtwork(
          name: widget.itemName,
          category: widget.category,
          width: widget.width,
          height: widget.height,
        );

    final url = widget.imageUrl;
    if (url.startsWith('data:image/')) {
      final comma = url.indexOf(',');
      if (comma < 0) return sampleArtwork();
      try {
        return Image.memory(
          base64Decode(url.substring(comma + 1)),
          width: widget.width,
          height: widget.height,
          cacheWidth: (widget.width * 2).round(),
          cacheHeight: (widget.height * 2).round(),
          fit: BoxFit.cover,
          errorBuilder: (_, __, ___) => sampleArtwork(),
        );
      } catch (_) {
        return sampleArtwork();
      }
    }
    if (_cacheItemKey != null) {
      final memBytes = _memoryBytes;
      if (memBytes != null) {
        return Image.memory(
          memBytes,
          width: widget.width,
          height: widget.height,
          cacheWidth: (widget.width * 2).round(),
          cacheHeight: (widget.height * 2).round(),
          fit: BoxFit.cover,
          gaplessPlayback: true,
          errorBuilder: (_, __, ___) => sampleArtwork(),
        );
      }
      final file = _cachedFile;
      if (file != null) {
        return Image.file(
          file,
          width: widget.width,
          height: widget.height,
          cacheWidth: (widget.width * 2).round(),
          cacheHeight: (widget.height * 2).round(),
          fit: BoxFit.cover,
          gaplessPlayback: true,
          errorBuilder: (_, __, ___) => sampleArtwork(),
        );
      }
      if (_finishedInitialLoad) return sampleArtwork();
      return ShimmerBox(
        width: widget.width,
        height: widget.height,
        borderRadius: 12,
      );
    }
    return sampleArtwork();
  }
}
